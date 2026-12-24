import {
  Array as Arr,
  String as Str,
  Context,
  Clock,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Order,
  Result,
  Predicate,
  Schema,
  Semaphore,
} from "effect";

import {
  Catalog,
  rankSuggestions,
  type SuggestionKind,
} from "./autocomplete.js";
import {
  ArcData,
  DataUnavailable,
  Provenance,
  ResourceQuery,
} from "./data-service.js";
import {
  ArcsAPIResponse,
  EventAPIResponse,
  ItemAPIResponse,
  TradersAPIResponse,
} from "./schema.js";
import {
  type CachePolicy,
  cacheKey,
  cachePolicy,
  Source,
  sourceLayer,
} from "./source.js";

export interface CacheStorage {
  readonly get: (key: string) => Effect.Effect<unknown>;
  readonly put: (
    key: string,
    value: typeof CacheRow.Encoded | number,
  ) => Effect.Effect<void>;
  readonly remove: (key: string) => Effect.Effect<void>;
  readonly entries: Effect.Effect<Map<string, unknown>>;
  readonly transaction: <A, E>(
    effect: Effect.Effect<A, E>,
  ) => Effect.Effect<A, E>;
}

const Value = Schema.Struct({
  body: Schema.String,
  bytes: Schema.Finite,
  fetchedAt: Schema.Finite,
});

export const CacheRow = Schema.Struct({
  generation: Schema.Finite,
  schedule: Schema.Boolean,
  /** The source answered, but nothing matched. Rows from before this field read as false. */
  empty: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
  value: Schema.NullOr(Value),
  retryAt: Schema.Finite,
  leaseUntil: Schema.Finite,
});

type CacheRow = typeof CacheRow.Type;

export const EncodedRead = Schema.Struct({
  body: Schema.String,
  provenance: Provenance,
});

export type EncodedRead = typeof EncodedRead.Type;

/** A row without its body: enough to decide what to reclaim or evict. */
type RowSummary = Omit<CacheRow, "value"> & {
  readonly value: { readonly bytes: number; readonly fetchedAt: number } | null;
};

const summarize = (row: CacheRow): RowSummary => ({
  ...row,
  value: row.value && {
    bytes: row.value.bytes,
    fetchedAt: row.value.fetchedAt,
  },
});

const prefix = "entry:";

const storageKey = (query: ResourceQuery) => `${prefix}${cacheKey(query)}`;

/** Every lookup depends on these, so a lookup never evicts them. */
const pinnedKeys = new Set(
  Arr.map(
    [
      { resource: "items-catalog" },
      { resource: "arcs-catalog" },
      { resource: "events-schedule" },
      { resource: "traders" },
    ] as const,
    storageKey,
  ),
);

const decodeRow = Schema.decodeUnknownEffect(CacheRow);

const rowAt = Effect.fnUntraced(function* (storage: CacheStorage, key: string) {
  const row = yield* storage.get(key);

  return Predicate.isUndefined(row)
    ? Option.none<CacheRow>()
    : Option.some(yield* decodeRow(row).pipe(Effect.orDie));
});

const usable = (row: RowSummary, now: number, policy: CachePolicy) =>
  Predicate.isNotNull(row.value) &&
  now - row.value.fetchedAt <=
    (row.schedule ? policy.scheduleFreshMs - 1 : policy.metadataFallbackMs);

const freshMs = (row: RowSummary, policy: CachePolicy) => {
  if (row.schedule) return policy.scheduleFreshMs;

  return row.empty ? policy.emptyFreshMs : policy.metadataFreshMs;
};

/** Failed and empty lookups go first, then whatever was refreshed longest ago. */
const evictionOrder = Order.combine(
  Order.mapInput(
    Order.Boolean,
    ([, row]: readonly [string, RowSummary]) =>
      Predicate.isNotNull(row.value) && !row.empty,
  ),
  Order.mapInput(
    Order.Number,
    ([, row]: readonly [string, RowSummary]) => row.generation,
  ),
);

const bytesExcept = (rows: ReadonlyMap<string, RowSummary>, key: string) =>
  Arr.reduce([...rows], 0, (total, [entryKey, row]) =>
    entryKey === key ? total : total + (row.value?.bytes ?? 0),
  );

const fallback = (
  row: CacheRow,
  now: number,
  policy: CachePolicy,
): Option.Option<EncodedRead> =>
  !row.schedule && Predicate.isNotNull(row.value) && usable(row, now, policy)
    ? Option.some({
        body: row.value.body,
        provenance: { freshness: "fallback", fetchedAt: row.value.fetchedAt },
      })
    : Option.none();

export const makeCache = Effect.fnUntraced(function* (
  storage: CacheStorage,
  options: {
    readonly baseUrl?: string;
    readonly policy?: CachePolicy;
  } = {},
) {
  const policy = options.policy ?? cachePolicy;
  const source = yield* Source;

  const locks = new Map<
    string,
    { semaphore: Semaphore.Semaphore; users: number }
  >();

  const fetchEncoded = Effect.fnUntraced(function* <A, I>(
    query: ResourceQuery,
    schema: Schema.Codec<A, I>,
    isEmpty: Predicate.Predicate<A> = () => false,
  ) {
    const value = yield* source.fetch(query, schema);

    const encoded = yield* Schema.encodeEffect(schema)(value).pipe(
      Effect.mapError(
        () =>
          new DataUnavailable({ resource: query.resource, reason: "source" }),
      ),
    );

    const body = yield* Schema.encodeEffect(
      Schema.fromJsonString(Schema.Unknown),
    )(encoded).pipe(Effect.orDie);

    return { body, empty: isEmpty(value) };
  });

  const fetch = (query: ResourceQuery) =>
    Match.value(query).pipe(
      Match.when(
        (query) =>
          query.resource === "items-catalog" ||
          query.resource === "arcs-catalog",
        (query) =>
          source.fetchCatalog(query.resource).pipe(
            Effect.flatMap(Schema.encodeEffect(Schema.fromJsonString(Catalog))),
            Effect.map((body) => ({ body, empty: false })),
            Effect.mapError(
              () =>
                new DataUnavailable({
                  resource: query.resource,
                  reason: "source",
                }),
            ),
          ),
      ),
      Match.when({ resource: "items" }, (query) =>
        fetchEncoded(query, ItemAPIResponse, ({ data }) =>
          Arr.isReadonlyArrayEmpty(data),
        ),
      ),
      Match.when({ resource: "arcs" }, (query) =>
        fetchEncoded(query, ArcsAPIResponse, ({ data }) =>
          Arr.isReadonlyArrayEmpty(data),
        ),
      ),
      Match.when({ resource: "traders" }, (query) =>
        fetchEncoded(query, TradersAPIResponse),
      ),
      Match.when({ resource: "events-schedule" }, (query) =>
        fetchEncoded(query, EventAPIResponse),
      ),
      Match.exhaustive,
    );

  /**
   * Summaries of every stored row, loaded once so that a miss does not read all
   * the bodies. This object is the only writer, so the copy stays accurate. It
   * is dropped when a transaction does not commit.
   */
  let index: Map<string, RowSummary> | undefined;

  const loadIndex = Effect.gen(function* () {
    if (Predicate.isNotUndefined(index)) return index;
    const loaded = new Map<string, RowSummary>();

    for (const [key, raw] of yield* storage.entries)
      loaded.set(key, summarize(yield* decodeRow(raw).pipe(Effect.orDie)));

    index = loaded;

    return loaded;
  });

  const transaction = <A, E>(effect: Effect.Effect<A, E>) =>
    storage.transaction(effect).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit)) index = undefined;
        }),
      ),
    );

  const putRow = Effect.fnUntraced(function* (key: string, row: CacheRow) {
    yield* storage.put(key, row);
    (yield* loadIndex).set(key, summarize(row));
  });

  const removeRow = Effect.fnUntraced(function* (key: string) {
    yield* storage.remove(key);
    (yield* loadIndex).delete(key);
  });

  /** Evicts other lookups until `fits` holds. Answers whether it does. */
  const evictUntil = Effect.fnUntraced(function* (
    key: string,
    now: number,
    fits: (rows: ReadonlyMap<string, RowSummary>) => boolean,
  ) {
    const candidates = Arr.sort(
      Arr.filter(
        [...(yield* loadIndex)],
        ([entryKey, row]) =>
          entryKey !== key &&
          !pinnedKeys.has(entryKey) &&
          row.leaseUntil <= now,
      ),
      evictionOrder,
    );

    for (const [entryKey] of candidates) {
      if (fits(yield* loadIndex)) return true;
      yield* removeRow(entryKey);
    }

    return fits(yield* loadIndex);
  });

  const read = Effect.fn("ArcCache.read")(function* (input: ResourceQuery) {
    const query = yield* Schema.decodeEffect(ResourceQuery)(input).pipe(
      Effect.mapError(
        () =>
          new DataUnavailable({ resource: input.resource, reason: "query" }),
      ),
    );

    const key = storageKey(query);

    if (new TextEncoder().encode(key).byteLength > 2048) {
      return yield* new DataUnavailable({
        resource: query.resource,
        reason: "query",
      });
    }

    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        let lock = locks.get(key);

        if (Predicate.isUndefined(lock)) {
          lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
          locks.set(key, lock);
        }

        lock.users++;

        return lock;
      }),
      (lock) =>
        lock.semaphore.withPermit(
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;

            const claim = yield* transaction(
              Effect.gen(function* () {
                const row = yield* rowAt(storage, key);

                if (
                  Option.isSome(row) &&
                  Predicate.isNotNull(row.value.value)
                ) {
                  const age = now - row.value.value.fetchedAt;

                  if (age < freshMs(row.value, policy)) {
                    return {
                      kind: "ready",
                      result: {
                        body: row.value.value.body,
                        provenance: {
                          freshness: "fresh",
                          fetchedAt: row.value.value.fetchedAt,
                        },
                      },
                    } as const;
                  }
                }

                if (
                  Option.isSome(row) &&
                  (row.value.retryAt > now || row.value.leaseUntil > now)
                ) {
                  const cached = fallback(row.value, now, policy);

                  if (Option.isSome(cached))
                    return { kind: "ready", result: cached.value } as const;

                  return {
                    kind: "unavailable",
                    reason:
                      row.value.leaseUntil > now ? "refreshing" : "source",
                  } as const;
                }

                for (const [entryKey, entry] of yield* loadIndex) {
                  if (
                    entryKey !== key &&
                    !usable(entry, now, policy) &&
                    entry.retryAt <= now &&
                    entry.leaseUntil <= now
                  )
                    yield* removeRow(entryKey);
                }

                if (
                  Option.isNone(row) &&
                  !(yield* evictUntil(
                    key,
                    now,
                    (rows) => rows.size < policy.maxKeys,
                  ))
                ) {
                  return { kind: "unavailable", reason: "capacity" } as const;
                }

                const previous = yield* storage.get("generation");

                const generation =
                  (yield* Schema.decodeUnknownEffect(Schema.Finite)(
                    previous ?? 0,
                  ).pipe(Effect.orDie)) + 1;

                yield* storage.put("generation", generation);
                yield* putRow(key, {
                  generation,
                  schedule: query.resource === "events-schedule",
                  empty: Option.exists(row, (row) => row.empty),
                  value: Option.match(row, {
                    onNone: () => null,
                    onSome: (row) => row.value,
                  }),
                  retryAt: 0,
                  leaseUntil:
                    now +
                    (query.resource === "items-catalog" ||
                    query.resource === "arcs-catalog"
                      ? policy.catalogTimeoutMs
                      : policy.sourceTimeoutMs) +
                    1_000,
                });

                return { kind: "fetch", generation } as const;
              }),
            );

            if (claim.kind === "ready") return claim.result;

            if (claim.kind === "unavailable")
              return yield* new DataUnavailable({
                resource: query.resource,
                reason: claim.reason,
              });

            const response = yield* fetch(query).pipe(Effect.result);
            const completedAt = yield* Clock.currentTimeMillis;

            const completion = yield* transaction(
              Effect.gen(function* () {
                const current = yield* rowAt(storage, key);

                if (
                  Option.isNone(current) ||
                  current.value.generation !== claim.generation
                ) {
                  return new DataUnavailable({
                    resource: query.resource,
                    reason: "superseded",
                  });
                }

                if (Result.isSuccess(response)) {
                  const { body, empty } = response.success;
                  const bytes = new TextEncoder().encode(body).byteLength;

                  const fits =
                    bytes <=
                      Math.min(policy.maxEntryBytes, policy.maxCacheBytes) &&
                    (yield* evictUntil(
                      key,
                      completedAt,
                      (rows) =>
                        bytes + bytesExcept(rows, key) <= policy.maxCacheBytes,
                    ));

                  if (fits) {
                    yield* putRow(key, {
                      ...current.value,
                      empty,
                      value: { body, bytes, fetchedAt: completedAt },
                      retryAt: 0,
                      leaseUntil: 0,
                    });

                    return {
                      body,
                      provenance: {
                        freshness: "fresh",
                        fetchedAt: completedAt,
                      },
                    } as const;
                  }
                }

                yield* putRow(key, {
                  ...current.value,
                  retryAt: completedAt + policy.retryCooldownMs,
                  leaseUntil: 0,
                });
                const cached = fallback(current.value, completedAt, policy);

                if (Option.isSome(cached)) return cached.value;

                return new DataUnavailable({
                  resource: query.resource,
                  reason: "source",
                });
              }),
            );

            if (Schema.is(DataUnavailable)(completion))
              return yield* completion;

            return completion;
          }),
        ),
      (lock) =>
        Effect.sync(() => {
          lock.users--;

          if (lock.users === 0) locks.delete(key);
        }),
    );
  });

  const reset = transaction(
    Effect.gen(function* () {
      for (const key of (yield* storage.entries).keys()) yield* removeRow(key);
    }),
  );

  const suggest = Effect.fn("ArcCache.suggest")(function* (
    kind: SuggestionKind,
    query: string,
  ) {
    if (!Str.trim(query)) return [];

    const resource =
      kind === "events-maps" ? "events-schedule" : (`${kind}-catalog` as const);

    const row = yield* rowAt(storage, storageKey({ resource }));
    const now = yield* Clock.currentTimeMillis;

    if (
      Option.isNone(row) ||
      !usable(row.value, now, policy) ||
      !row.value.value
    )
      return [];
    const body = row.value.value.body;

    const names =
      resource === "events-schedule"
        ? Schema.decodeEffect(Schema.fromJsonString(EventAPIResponse))(
            body,
          ).pipe(
            Effect.map((response) =>
              Arr.flatMap(response.data, (event) => [event.name, event.map]),
            ),
          )
        : Schema.decodeEffect(Schema.fromJsonString(Catalog))(body).pipe(
            Effect.map((response) =>
              Arr.map(response.data, (item) => item.name),
            ),
          );

    return yield* names.pipe(
      Effect.map((names) => rankSuggestions(names, query)),
      Effect.orElseSucceed(() => []),
    );
  });

  return { read, reset, suggest };
});

export const dataFromReader = (
  read: (query: ResourceQuery) => Effect.Effect<EncodedRead, DataUnavailable>,
) => {
  const decode = Effect.fnUntraced(function* <A, I>(
    query: ResourceQuery,
    schema: Schema.Codec<A, I>,
  ) {
    const result = yield* read(query);

    const value = yield* Schema.decodeEffect(Schema.fromJsonString(schema))(
      result.body,
    ).pipe(
      Effect.mapError(
        () =>
          new DataUnavailable({ resource: query.resource, reason: "source" }),
      ),
    );

    return { value, provenance: result.provenance };
  });

  return ArcData.of({
    items: Effect.fnUntraced(function* (params) {
      const result = yield* decode(
        { resource: "items", params },
        ItemAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
    arcs: Effect.fnUntraced(function* (params) {
      const result = yield* decode(
        { resource: "arcs", params: { includeLoot: true, ...params } },
        ArcsAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
    traders: Effect.gen(function* () {
      const result = yield* decode({ resource: "traders" }, TradersAPIResponse);

      return { ...result, value: result.value.data };
    }),
    events: Effect.gen(function* () {
      const result = yield* decode(
        { resource: "events-schedule" },
        EventAPIResponse,
      );

      return { ...result, value: result.value.data };
    }),
  });
};

export class Cache extends Context.Service<
  Cache,
  Effect.Success<ReturnType<typeof makeCache>>
>()("@arctools/Cache") {}

export const cacheLayer = (
  storage: CacheStorage,
  options: Parameters<typeof makeCache>[1] = {},
) =>
  Layer.effect(Cache, makeCache(storage, options)).pipe(
    Layer.provide(sourceLayer(options)),
  );
