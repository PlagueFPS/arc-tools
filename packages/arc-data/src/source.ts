import { BASE_API_URL } from "@arctools/utils";
import {
  Layer,
  Context,
  Clock,
  Effect,
  Predicate,
  Redacted,
  Schema,
  SchemaIssue,
  Stream,
  Array as Arr,
  Record as Rec,
  String as Str,
} from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import {
  ArcData,
  DataUnavailable,
  type ResourceQuery,
} from "./data-service.js";
import {
  ArcsAPIResponse,
  CatalogItem,
  EventAPIResponse,
  ItemAPIResponse,
  TradersAPIResponse,
  isCosmetic,
} from "./schema.js";

export const cachePolicy = {
  metadataFreshMs: 86_400_000,
  /** Short, so a newly released item is found soon after someone asks for it. */
  emptyFreshMs: 3_600_000,
  metadataFallbackMs: 604_800_000,
  scheduleFreshMs: 60_000,
  retryCooldownMs: 60_000,
  sourceTimeoutMs: 1_800,
  catalogTimeoutMs: 15_000,
  maxKeys: 1024,
  maxEntryBytes: 96 * 1024,
  maxCacheBytes: 16 * 1024 * 1024,
  maxBodyBytes: 2 * 1024 * 1024,
} as const;

export type CachePolicy = { readonly [K in keyof typeof cachePolicy]: number };

/** The largest pages Metaforge serves that also fit `maxBodyBytes`, so a catalog takes few requests. */
const catalogPageSize = { items: 500, arcs: 100 } as const;

/** Bounds a pause, so one wrong header cannot stop lookups for days. */
const maxPauseMs = 3_600_000;

export interface SourceOptions {
  readonly baseUrl?: string;
  readonly policy?: CachePolicy;
  /** Metaforge allows 20 requests a minute without a key. */
  readonly apiKey?: Redacted.Redacted<string>;
}

type SourceBodyError = HttpClientError.HttpClientError | DataUnavailable;

export function canonicalRequest(query: ResourceQuery) {
  const params = new URLSearchParams();

  if (query.resource === "items" || query.resource === "arcs") {
    for (const [key, value] of Rec.toEntries<
      string,
      string | number | boolean | undefined
    >(query.params).sort(([a], [b]) => Str.localeCompare(b)(a))) {
      if (Predicate.isNotUndefined(value)) params.set(key, String(value));
    }
  }

  const suffix = params.size ? `?${params}` : "";

  return `/${query.resource}${suffix}`;
}

export const cacheKey = (query: ResourceQuery) =>
  `v1:json:${canonicalRequest(query)}`;

export const makeSource = Effect.fnUntraced(function* (
  options: SourceOptions = {},
) {
  const policy = options.policy ?? cachePolicy;
  const { apiKey } = options;
  let pausedUntil = 0;

  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.mapRequest((request) =>
      request.pipe(
        HttpClientRequest.prependUrl(options.baseUrl ?? BASE_API_URL),
        HttpClientRequest.acceptJson,
        HttpClientRequest.setHeader("User-Agent", "arc-tools"),
        (request) =>
          apiKey === undefined
            ? request
            : HttpClientRequest.setHeader(
                request,
                "X-API-Key",
                Redacted.value(apiKey),
              ),
      ),
    ),
    HttpClient.withScope,
  );

  /** Metaforge counts every request against one allowance, so a refusal pauses them all. */
  const pause = Effect.fnUntraced(function* (retryAfter: string | undefined) {
    const now = yield* Clock.currentTimeMillis;
    const seconds = Number(retryAfter ?? Number.NaN);

    const until = Number.isFinite(seconds)
      ? now + seconds * 1000
      : Date.parse(retryAfter ?? "");

    pausedUntil = Math.min(
      now + maxPauseMs,
      Number.isFinite(until) ? until : now + policy.retryCooldownMs,
    );
    yield* Effect.logWarning("Metaforge rate limit reached").pipe(
      Effect.annotateLogs({ pausedMs: pausedUntil - now }),
    );
  });

  const fetchWithin = Effect.fn("ArcData.source")(
    function* <A, I>(
      query: ResourceQuery,
      schema: Schema.Codec<A, I>,
      path: string,
      _timeoutMs: number,
    ) {
      if ((yield* Clock.currentTimeMillis) < pausedUntil)
        return yield* new DataUnavailable({
          resource: query.resource,
          reason: "source",
        });

      const response = yield* client.get(path);

      if (response.status === 429)
        yield* pause(response.headers["retry-after"]);

      yield* HttpClientResponse.filterStatusOk(response);

      const bytes = yield* response.stream.pipe(
        Stream.limitBytes<SourceBodyError, never>(policy.maxBodyBytes, () =>
          Stream.fail(
            new DataUnavailable({
              resource: query.resource,
              reason: "source",
            }),
          ),
        ),
        Stream.mkUint8Array,
      );

      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
        new TextDecoder().decode(bytes),
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Metaforge schema failure").pipe(
            Effect.annotateLogs({
              resource: query.resource,
              paths: Arr.map(
                SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues,
                (issue) => issue.path,
              ),
            }),
          ),
        ),
      );
    },
    (effect, query, _schema, _path, timeoutMs) =>
      effect.pipe(
        Effect.scoped,
        Effect.timeout(timeoutMs),
        Effect.mapError(
          () =>
            new DataUnavailable({ resource: query.resource, reason: "source" }),
        ),
      ),
  );

  const fetch = <A, I>(query: ResourceQuery, schema: Schema.Codec<A, I>) =>
    fetchWithin(query, schema, canonicalRequest(query), policy.sourceTimeoutMs);

  const fetchCatalog = Effect.fn("ArcData.catalog")(
    function* (resource: "items-catalog" | "arcs-catalog") {
      const query = { resource };
      const endpoint = resource === "items-catalog" ? "items" : "arcs";

      const Page = Schema.Struct({
        data: Schema.Array(CatalogItem),
        pagination: Schema.Struct({
          page: Schema.Int.check(Schema.isGreaterThan(0)),
          total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          totalPages: Schema.Int.check(
            Schema.isBetween({ minimum: 1, maximum: 64 }),
          ),
          hasNextPage: Schema.Boolean,
        }),
      });

      const rows: (typeof CatalogItem.Type)[] = [];
      let total = 0;
      let totalPages = 1;

      for (let page = 1; page <= totalPages; page++) {
        const result = yield* fetchWithin(
          query,
          Page,
          `/${endpoint}?limit=${catalogPageSize[endpoint]}&page=${page}`,
          policy.catalogTimeoutMs,
        );

        if (page === 1) {
          total = result.pagination.total;
          totalPages = result.pagination.totalPages;
        }

        if (
          result.pagination.page !== page ||
          result.pagination.total !== total ||
          result.pagination.totalPages !== totalPages ||
          result.pagination.hasNextPage !== page < totalPages
        )
          return yield* new DataUnavailable({ resource, reason: "source" });
        rows.push(...result.data);
      }

      if (rows.length !== total)
        return yield* new DataUnavailable({ resource, reason: "source" });

      return {
        data: Arr.map(
          Arr.filter(rows, (row) => !isCosmetic(row)),
          ({ name }) => ({ name }),
        ),
      };
    },
    (effect, resource) =>
      effect.pipe(
        Effect.timeout(policy.catalogTimeoutMs),
        Effect.mapError(
          () => new DataUnavailable({ resource, reason: "source" }),
        ),
      ),
  );

  return { fetch, fetchCatalog };
});

export const makeUncachedData = Effect.gen(function* () {
  const source = yield* makeSource();

  const read = Effect.fnUntraced(function* <A, I>(
    query: ResourceQuery,
    schema: Schema.Codec<A, I>,
  ) {
    const response = yield* source.fetch(query, schema);

    return {
      value: response,
      provenance: {
        freshness: "fresh" as const,
        fetchedAt: yield* Clock.currentTimeMillis,
      },
    };
  });

  return ArcData.of({
    items: Effect.fnUntraced(function* (params) {
      const result = yield* read(
        { resource: "items", params },
        ItemAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
    arcs: Effect.fnUntraced(function* (params) {
      const result = yield* read(
        { resource: "arcs", params: { includeLoot: true, ...params } },
        ArcsAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
    traders: Effect.gen(function* () {
      const result = yield* read({ resource: "traders" }, TradersAPIResponse);

      return { ...result, value: result.value.data };
    }),
    events: Effect.gen(function* () {
      const result = yield* read(
        { resource: "events-schedule" },
        EventAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
  });
});

export class Source extends Context.Service<
  Source,
  Effect.Success<ReturnType<typeof makeSource>>
>()("@arctools/Source") {}

export const sourceLayer = (options: Parameters<typeof makeSource>[0] = {}) =>
  Layer.effect(Source, makeSource(options));

export const layerUncached = Layer.effect(ArcData, makeUncachedData);
