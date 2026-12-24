import type { BotOperations } from "@arctools/bot-contracts";
import { localWebsiteOrigin } from "@arctools/bot-contracts/origins";
import {
  AccountError,
  EnrollmentNonce,
  EnrollmentSession,
  OAuthCompletion,
  enrollmentTiming,
} from "@arctools/twitch/server";
import { cryptoLayer, randomCredential } from "@arctools/utils/crypto";
import { digest } from "@arctools/utils/http";
import {
  Effect,
  Schema,
  Struct,
  Array as Arr,
  String as Str,
  Option,
} from "effect";

import type { WebsiteUnavailable } from "./errors.js";

export const enrollmentCookie = "__Host-arctools-enrollment";

export const localEnrollmentCookie = "arctools-enrollment-local";

export const enrollmentCookiePolicy = (request: Request) => {
  const url = new URL(request.url);

  if (url.origin === localWebsiteOrigin)
    return Option.some({ name: localEnrollmentCookie, secure: false });

  if (url.protocol === "https:")
    return Option.some({ name: enrollmentCookie, secure: true });

  return Option.none<{ readonly name: string; readonly secure: boolean }>();
};

const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const BrowserSession = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));

const CallbackCode = Schema.NonEmptyString.check(Schema.isMaxLength(2048));

const readSession = Effect.fnUntraced(function* (request: Request) {
  const policy = enrollmentCookiePolicy(request);

  if (Option.isNone(policy)) return yield* new AccountError({ code: "input" });
  const cookie = request.headers.get("cookie") ?? "";

  if (cookie.length > 4096) return yield* new AccountError({ code: "input" });

  const values = Arr.filter(
    Arr.map(Str.split(cookie, ";"), (entry) => Str.trim(entry)),
    // oxlint-disable-next-line effecttsgo/prefer-effect-string -- Native split preserves the limit argument.
    (entry) => !!(entry.split("=", 1)[0] === policy.value.name),
  );

  if (values.length === 0) return Option.none<typeof EnrollmentSession.Type>();

  if (values.length !== 1) return yield* new AccountError({ code: "input" });

  const value = Option.fromNullishOr(values[0]).pipe(
    Option.map(Str.slice(policy.value.name.length + 1)),
  );

  const valid = yield* Schema.decodeEffect(BrowserSession)(
    yield* Effect.fromOption(value, () => new AccountError({ code: "input" })),
  ).pipe(Effect.mapError(() => new AccountError({ code: "input" })));

  return Option.some(
    yield* Schema.decodeEffect(EnrollmentSession)(yield* digest(valid)).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    ),
  );
});

const requiredSession = Effect.fnUntraced(function* (request: Request) {
  const session = yield* readSession(request);

  if (Option.isNone(session)) return yield* new AccountError({ code: "state" });

  return session.value;
});

/**
 * Who is asking, for rate limiting. An IPv6 customer gets a whole /64, so every
 * address in it counts as one visitor.
 */
export const visitorKey = (request: Request) =>
  Option.fromNullishOr(request.headers.get("cf-connecting-ip")).pipe(
    Option.map((address) => {
      if (!address.includes(":")) return address;

      const [head, tail = ""] = Str.split(address, "::");
      const groups = (part: string) => (part ? Str.split(part, ":") : []);
      const left = groups(head);
      const right = groups(tail);
      const zeros = Arr.makeBy(8 - left.length - right.length, () => "0");

      return Arr.join(
        Arr.take(
          [...left, ...(address.includes("::") ? zeros : []), ...right],
          4,
        ),
        ":",
      );
    }),
  );

export const websiteHttp = <R>(
  client: Effect.Effect<BotOperations, WebsiteUnavailable, R>,
  canonicalOrigin?: Effect.Effect<string, WebsiteUnavailable, R>,
  allowed: (visitor: string) => Effect.Effect<boolean, never, R> = () =>
    Effect.succeed(true),
) => {
  const handlers = {
    leave: Effect.fnUntraced(
      function* (request: Request) {
        if (request.method !== "POST")
          return new Response(null, {
            status: 405,
            headers: { ...headers, Allow: "POST" },
          });
        const url = new URL(request.url);
        const origin = request.headers.get("origin");

        if (
          Option.isNone(enrollmentCookiePolicy(request)) ||
          !origin ||
          origin !== url.origin ||
          (request.headers.has("sec-fetch-site") &&
            request.headers.get("sec-fetch-site") !== "same-origin")
        )
          return new Response(null, { status: 403, headers });

        const canonical = canonicalOrigin ? yield* canonicalOrigin : null;

        if (origin !== canonical)
          return new Response(null, { status: 403, headers });

        if (
          url.search ||
          (yield* Effect.tryPromise(() => request.text())) !== ""
        )
          return new Response(null, { status: 400, headers });
        const session = yield* requiredSession(request);
        const result = yield* (yield* client).enrollmentLeave(session);

        return Response.json(result, { headers });
      },
      (effect) =>
        effect.pipe(
          Effect.timeout(12_000),
          Effect.catchTag("AccountError", (error) =>
            error.code === "state" || error.code === "input"
              ? Effect.succeed(new Response(null, { status: 401, headers }))
              : error,
          ),
          Effect.catchCause(() =>
            Effect.succeed(new Response(null, { status: 503, headers })),
          ),
        ),
    ),
    begin: Effect.fnUntraced(
      function* (request: Request) {
        const visitor = visitorKey(request);

        if (Option.isSome(visitor) && !(yield* allowed(visitor.value)))
          return Response.json(
            { error: "enrollment-rate-limited" },
            { status: 429, headers: { ...headers, "Retry-After": "60" } },
          );

        if (request.url.length > 4096)
          return yield* new AccountError({ code: "input" });
        const policy = enrollmentCookiePolicy(request);

        if (Option.isNone(policy))
          return yield* new AccountError({ code: "input" });
        const previousSession = yield* readSession(request);
        const credential = yield* randomCredential;
        const state = `enroll.${yield* randomCredential}`;
        const session = EnrollmentSession.make(yield* digest(credential));

        const location = yield* (yield* client).enrollmentBegin({
          session,
          previousSession: Option.getOrNull(previousSession),
          state,
        });

        return new Response(null, {
          status: 302,
          headers: {
            ...headers,
            Location: location,
            "Set-Cookie": `${policy.value.name}=${credential}; Path=/${policy.value.secure ? "; Secure" : ""}; HttpOnly; SameSite=Lax; Max-Age=86400`,
          },
        });
      },
      (effect) =>
        effect.pipe(
          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This HTTP adapter owns the Web Crypto runtime for enrollment credentials.
          Effect.provide(cryptoLayer),
          Effect.timeout(12_000),
          Effect.catchCause(() =>
            Effect.succeed(
              Response.json(
                { error: "enrollment-unavailable" },
                { status: 503, headers },
              ),
            ),
          ),
        ),
    ),
    status: Effect.fnUntraced(
      function* (request: Request) {
        if (request.url.length > 4096)
          return yield* new AccountError({ code: "input" });
        const session = yield* requiredSession(request);
        const status = yield* (yield* client).enrollmentStatus(session);

        return Response.json(status, { headers });
      },
      (effect) =>
        effect.pipe(
          Effect.timeout(12_000),
          Effect.catchTag("AccountError", (error) =>
            error.code === "state" || error.code === "input"
              ? Effect.succeed(
                  Response.json(
                    { error: "enrollment-unavailable" },
                    { status: 401, headers },
                  ),
                )
              : error,
          ),
          Effect.catchCause(() =>
            Effect.succeed(
              Response.json(
                { error: "enrollment-unavailable" },
                { status: 503, headers },
              ),
            ),
          ),
        ),
    ),
    completeEnrollment: Effect.fnUntraced(function* (
      request: Request,
      url: URL,
    ) {
      const session = yield* requiredSession(request);

      if (
        url.searchParams.getAll("state").length !== 1 ||
        url.searchParams.getAll("code").length > 1 ||
        url.searchParams.getAll("error").length > 1
      )
        return yield* new AccountError({ code: "input" });

      const state = yield* Schema.decodeUnknownEffect(EnrollmentNonce)(
        url.searchParams.get("state"),
      ).pipe(Effect.mapError(() => new AccountError({ code: "input" })));

      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");

      if (
        error !== null &&
        (error.length === 0 || error.length > 128 || code !== null)
      )
        return yield* new AccountError({ code: "input" });

      const outcome =
        error !== null
          ? ({ kind: "denied" } satisfies Parameters<
              BotOperations["enrollmentComplete"]
            >[0]["outcome"])
          : ({
              kind: "accepted",
              code: yield* Schema.decodeUnknownEffect(CallbackCode)(code).pipe(
                Effect.mapError(() => new AccountError({ code: "input" })),
              ),
            } satisfies Parameters<
              BotOperations["enrollmentComplete"]
            >[0]["outcome"]);

      yield* (yield* client).enrollmentComplete({ session, state, outcome });

      return new Response(null, {
        status: 303,
        headers: { ...headers, Location: "/connect" },
      });
    }),
  };

  return {
    ...handlers,
    callback: Effect.fnUntraced(
      function* (request: Request) {
        if (request.url.length > 4096)
          return Response.json(
            { error: "invalid-callback" },
            { status: 400, headers },
          );
        const url = new URL(request.url);

        if (url.searchParams.getAll("state").length !== 1)
          return Response.json(
            { error: "invalid-callback" },
            { status: 400, headers },
          );

        if (
          Option.fromNullishOr(url.searchParams.get("state")).pipe(
            Option.exists(Str.startsWith("enroll.")),
          )
        )
          return yield* handlers
            .completeEnrollment(request, url)
            .pipe(Effect.timeout(enrollmentTiming.callbackMs));

        if (url.searchParams.getAll("code").length !== 1)
          return Response.json(
            { error: "invalid-callback" },
            { status: 400, headers },
          );

        const input = yield* Schema.decodeUnknownEffect(
          OAuthCompletion.mapFields(Struct.omit(["operator"])),
        )({
          state: url.searchParams.get("state"),
          code: url.searchParams.get("code"),
        });

        yield* (yield* client)
          .completeOperatorOAuth(input)
          .pipe(Effect.timeout(12_000));

        return new Response(
          "<!doctype html><meta name=referrer content=no-referrer><title>ARC Tools authorization</title><p>Authorization recorded. Run setup again in the CLI.</p>",
          { headers: { ...headers, "Content-Type": "text/html" } },
        );
      },
      (effect) =>
        effect.pipe(
          Effect.catchTag("WebsiteUnavailable", () =>
            Effect.succeed(
              Response.json(
                { error: "enrollment-unavailable" },
                { status: 503, headers },
              ),
            ),
          ),
          Effect.catchCause(() =>
            Effect.succeed(
              Response.json(
                { error: "authorization-failed" },
                { status: 400, headers },
              ),
            ),
          ),
        ),
    ),
  };
};

export const enrollmentHead = () =>
  new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
