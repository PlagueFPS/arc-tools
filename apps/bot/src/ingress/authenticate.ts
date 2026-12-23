import { bounded, eventSubTiming } from "@arctools/twitch/server";
import {
  Effect,
  Predicate,
  Redacted,
  Schema,
  Stream,
  String as Str,
} from "effect";
import { Mac, Signature } from "effect/crypto";
import { Hex } from "effect/encoding";
import type { HttpServerError, HttpServerRequest } from "effect/http";

import type { EnvironmentConfig } from "../config.js";

export class IngressError extends Schema.TaggedError<
  IngressError,
  { readonly brand: unique symbol }
>()("IngressError", { status: Schema.Literals([400, 401, 408, 413]) }) {}

type IngressBodyError = HttpServerError.HttpServerError | IngressError;

export const ingressPolicy = {
  maxBytes: 64 * 1024,
  bodyMs: 750,
  twitchAgeMs: eventSubTiming.maxAgeMs,
  discordAgeMs: 300_000,
  autocompleteMs: 250,
  futureSkewMs: eventSubTiming.futureSkewMs,
} as const;

const TwitchAuthenticationHeaders = Schema.Struct({
  "twitch-eventsub-message-id": bounded(128),
  "twitch-eventsub-message-timestamp": Schema.String.check(
    Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/),
  ),
  "twitch-eventsub-message-signature": Schema.String.check(
    Schema.isPattern(/^sha256=[a-fA-F0-9]{64}$/),
  ),
});

const DiscordAuthenticationHeaders = Schema.Struct({
  "x-signature-timestamp": Schema.String.check(Schema.isPattern(/^\d{1,12}$/)),
  "x-signature-ed25519": Schema.String.check(
    Schema.isPattern(/^[a-fA-F0-9]{128}$/),
  ),
});

const combined = (prefix: string, body: Uint8Array) => {
  const head = new TextEncoder().encode(prefix);
  const bytes = new Uint8Array(head.byteLength + body.byteLength);
  bytes.set(head);
  bytes.set(body, head.byteLength);

  return bytes;
};

export const readBody = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const length = request.headers["content-length"];

  if (
    Predicate.isNotUndefined(length) &&
    (!/^\d+$/.test(length) || Number(length) > ingressPolicy.maxBytes)
  )
    return yield* new IngressError({
      status: /^\d+$/.test(length) ? 413 : 400,
    });

  return yield* request.stream.pipe(
    Stream.limitBytes<IngressBodyError, never>(ingressPolicy.maxBytes, () =>
      Stream.fail(new IngressError({ status: 413 })),
    ),
    Stream.mkUint8Array,
    Effect.timeout(ingressPolicy.bodyMs),
    Effect.mapError((error) =>
      Predicate.isTagged(error, "IngressError")
        ? error
        : new IngressError({
            status: Predicate.isTagged(error, "TimeoutError") ? 408 : 400,
          }),
    ),
  );
});

const fresh = (timestamp: number, receivedAt: number, age: number) =>
  Number.isFinite(timestamp) &&
  timestamp >= receivedAt - age &&
  timestamp <= receivedAt + ingressPolicy.futureSkewMs;

export const verifyTwitch = Effect.fnUntraced(function* (
  headers: HttpServerRequest.HttpServerRequest["headers"],
  bytes: Uint8Array,
  receivedAt: number,
  secret: Redacted.Redacted<string>,
) {
  const authentication = yield* Schema.decodeUnknownEffect(
    TwitchAuthenticationHeaders,
  )(headers).pipe(Effect.mapError(() => new IngressError({ status: 401 })));

  const id = authentication["twitch-eventsub-message-id"];
  const timestamp = authentication["twitch-eventsub-message-timestamp"];

  const signature = yield* Hex.decode(
    Str.slice(7)(authentication["twitch-eventsub-message-signature"]),
  ).pipe(
    Effect.fromResult,
    Effect.mapError(() => new IngressError({ status: 401 })),
  );

  if (!fresh(Date.parse(timestamp), receivedAt, ingressPolicy.twitchAgeMs))
    return yield* new IngressError({ status: 401 });

  const mac = yield* Mac.Mac;

  const key = yield* Mac.key(
    Mac.hmacSha256,
    new TextEncoder().encode(Redacted.value(secret)),
  ).pipe(Effect.mapError(() => new IngressError({ status: 401 })));

  const valid = yield* mac
    .verify(key, signature, combined(id + timestamp, bytes))
    .pipe(Effect.mapError(() => new IngressError({ status: 401 })));

  if (!valid) return yield* new IngressError({ status: 401 });

  return id;
});

export const verifyDiscord = Effect.fnUntraced(function* (
  headers: HttpServerRequest.HttpServerRequest["headers"],
  bytes: Uint8Array,
  receivedAt: number,
  publicKey: string,
) {
  const authentication = yield* Schema.decodeUnknownEffect(
    DiscordAuthenticationHeaders,
  )(headers).pipe(Effect.mapError(() => new IngressError({ status: 401 })));

  const timestamp = authentication["x-signature-timestamp"];

  const signature = yield* Hex.decode(
    authentication["x-signature-ed25519"],
  ).pipe(
    Effect.fromResult,
    Effect.mapError(() => new IngressError({ status: 401 })),
  );

  const keyBytes = yield* Hex.decode(publicKey).pipe(
    Effect.fromResult,
    Effect.mapError(() => new IngressError({ status: 401 })),
  );

  if (!fresh(Number(timestamp) * 1000, receivedAt, ingressPolicy.discordAgeMs))
    return yield* new IngressError({ status: 401 });

  const signatures = yield* Signature.Signature;

  const key = yield* Signature.publicKey(Signature.ed25519, keyBytes).pipe(
    Effect.mapError(() => new IngressError({ status: 401 })),
  );

  const valid = yield* signatures
    .verify(key, signature, combined(timestamp, bytes))
    .pipe(Effect.mapError(() => new IngressError({ status: 401 })));

  if (!valid) return yield* new IngressError({ status: 401 });
});

/** Parses a verified body as JSON of the given shape. */
export const decodeBody = Effect.fnUntraced(function* <A, I>(
  bytes: Uint8Array,
  schema: Schema.Codec<A, I>,
) {
  const text = yield* Effect.try({
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: () => new IngressError({ status: 400 }),
  });

  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
    Effect.mapError(() => new IngressError({ status: 400 })),
  );
});

export interface IngressConfig {
  readonly identity: EnvironmentConfig;
  readonly twitchSigningSecret: Redacted.Redacted<string>;
  readonly discordPublicKey: string;
  readonly callback: string;
  readonly receivedAt: number;
}
