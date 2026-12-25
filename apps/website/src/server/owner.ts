import type { BotOperations } from "@arctools/bot-contracts";
import { OwnerCode, OwnerSession } from "@arctools/twitch/owner";
import type { OwnerView } from "@arctools/twitch/owner";
import { AccountError } from "@arctools/twitch/server";
import { cryptoLayer, randomCredential } from "@arctools/utils/crypto";
import { Cause, Effect, Option, Schema, String as Str } from "effect";

import { ownerPath } from "../routes.js";
import {
  cookiePolicy,
  isSameOrigin,
  readCookie,
  setCookie,
} from "./cookies.js";
import { privateHeaders as headers, visitorKey } from "./enrollment.js";
import type { WebsiteUnavailable } from "./errors.js";

const statePurpose = "owner-state";

const sessionPurpose = "owner";

const empty = (status: number, extra?: Record<string, string>) =>
  new Response(null, { status, headers: { ...headers, ...extra } });

const expired = { sameSite: "Strict", maxAgeSeconds: 0 } as const;

/** Bot refuses a missing, altered or expired session with this code. */
const hasNoSession = (cause: Cause.Cause<unknown>) =>
  Option.exists(
    Cause.findErrorOption(cause),
    (error) => Schema.is(AccountError)(error) && error.code === "state",
  );

const requiredCookie = Effect.fnUntraced(function* (
  request: Request,
  purpose: string,
) {
  const policy = yield* Effect.fromOption(
    cookiePolicy(request, purpose),
    () => new AccountError({ code: "input" }),
  );

  const value = yield* Effect.fromOption(
    yield* readCookie(request, policy),
    () => new AccountError({ code: "state" }),
  );

  return { policy, value };
});

const requiredSession = (request: Request) =>
  requiredCookie(request, sessionPurpose).pipe(
    Effect.flatMap(({ value }) => Schema.decodeEffect(OwnerSession)(value)),
    Effect.mapError(() => new AccountError({ code: "state" })),
  );

/** Whether this is Twitch's answer to an owner sign-in rather than an enrollment. */
export const isOwnerCallback = (request: Request) =>
  Str.startsWith("owner.")(
    new URL(request.url).searchParams.get("state") ?? "",
  );

/**
 * The owner page's endpoints. The browser only holds the session that Bot
 * signed; Bot decides what it allows on every request.
 */
export const ownerHttp = <R>(
  client: Effect.Effect<BotOperations, WebsiteUnavailable, R>,
  canonicalOrigin: Effect.Effect<string, WebsiteUnavailable, R>,
  allowed: (visitor: string) => Effect.Effect<boolean, never, R>,
) => {
  const reply = <E>(
    view: Effect.Effect<OwnerView, AccountError | E, R>,
    timeoutMs: number,
  ) =>
    view.pipe(
      Effect.timeout(timeoutMs),
      Effect.map((view) => Response.json(view, { headers })),
      Effect.catchCause((cause) =>
        Effect.succeed(empty(hasNoSession(cause) ? 401 : 503)),
      ),
    );

  /** Accepts an empty POST from our own page only. */
  const trusted = Effect.fnUntraced(
    function* (request: Request) {
      if (request.method !== "POST")
        return Option.some(empty(405, { Allow: "POST" }));

      if (
        !isSameOrigin(request) ||
        new URL(request.url).origin !== (yield* canonicalOrigin)
      )
        return Option.some(empty(403));

      return Option.none<Response>();
    },
    Effect.orElseSucceed(() => Option.some(empty(503))),
  );

  return {
    begin: Effect.fnUntraced(
      function* (request: Request) {
        const visitor = visitorKey(request);

        if (Option.isSome(visitor) && !(yield* allowed(visitor.value)))
          return empty(429, { "Retry-After": "60" });

        const policy = yield* Effect.fromOption(
          cookiePolicy(request, statePurpose),
          () => new AccountError({ code: "input" }),
        );

        const state = `owner.${yield* randomCredential}`;
        const location = yield* (yield* client).ownerBegin(state);

        return empty(302, {
          Location: location,
          // Twitch sends the browser back here, which Strict would not allow.
          "Set-Cookie": setCookie(policy, state, {
            sameSite: "Lax",
            maxAgeSeconds: 600,
          }),
        });
      },
      (effect) =>
        effect.pipe(
          // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This HTTP adapter owns the Web Crypto runtime for sign-in state.
          Effect.provide(cryptoLayer),
          Effect.timeout(12_000),
          Effect.catchCause(() => Effect.succeed(empty(503))),
        ),
    ),
    callback: Effect.fnUntraced(
      function* (request: Request) {
        const url = new URL(request.url);
        const states = url.searchParams.getAll("state");
        const started = yield* requiredCookie(request, statePurpose);

        if (
          request.url.length > 4096 ||
          states.length !== 1 ||
          states[0] !== started.value
        )
          return yield* new AccountError({ code: "state" });

        const response = empty(303, { Location: ownerPath });
        response.headers.append(
          "Set-Cookie",
          setCookie(started.policy, "", expired),
        );

        // The owner declined on Twitch, so the page offers to sign in again.
        if (url.searchParams.has("error")) return response;

        const code = yield* Schema.decodeUnknownEffect(OwnerCode)(
          url.searchParams.get("code"),
        );

        const session = yield* (yield* client).ownerSignIn(code);

        const policy = yield* Effect.fromOption(
          cookiePolicy(request, sessionPurpose),
          () => new AccountError({ code: "input" }),
        );

        response.headers.append(
          "Set-Cookie",
          setCookie(policy, session, {
            sameSite: "Strict",
            maxAgeSeconds: 3600,
          }),
        );

        return response;
      },
      (effect) =>
        effect.pipe(
          Effect.timeout(12_000),
          Effect.tapError((error) =>
            Effect.logWarning("Owner sign-in failed").pipe(
              Effect.annotateLogs({
                code: Schema.is(AccountError)(error) ? error.code : error._tag,
              }),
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
    status: (request: Request) =>
      request.method === "GET"
        ? reply(
            Effect.gen(function* () {
              const session = yield* requiredSession(request);

              return yield* (yield* client).ownerStatus(session);
            }),
            12_000,
          )
        : Effect.succeed(empty(405, { Allow: "GET" })),
    repair: Effect.fnUntraced(function* (request: Request) {
      const refused = yield* trusted(request);

      if (Option.isSome(refused)) return refused.value;

      return yield* reply(
        Effect.gen(function* () {
          const session = yield* requiredSession(request);

          return yield* (yield* client).ownerRepair(session);
        }),
        // Setup reads and creates every channel's subscription.
        28_000,
      );
    }),
    signOut: Effect.fnUntraced(function* (request: Request) {
      const refused = yield* trusted(request);

      if (Option.isSome(refused)) return refused.value;

      return Option.match(cookiePolicy(request, sessionPurpose), {
        onNone: () => empty(403),
        onSome: (policy) =>
          empty(204, { "Set-Cookie": setCookie(policy, "", expired) }),
      });
    }),
  };
};
