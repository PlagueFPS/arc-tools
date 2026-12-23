import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { Clock, Effect, Match, Predicate, Semaphore } from "effect";

import { AccountError } from "../contracts.js";
import type { AccountContext } from "./context.js";
import { type SharedAccount, policy } from "./state.js";

/**
 * Owns the app access token. One caller at a time mints or validates it, and it
 * is checked again every hour.
 */
export const appCredentials = Effect.fnUntraced(function* ({
  config,
  store,
  provider,
  rules,
}: AccountContext) {
  const { current } = rules;

  const tokenLock = yield* Semaphore.make(1);
  let validatedGeneration = "";

  const invalidateSession = (state: SharedAccount, generation: string) => {
    if (current(state) && state.session?.generation === generation) {
      state.session = null;
      state.tokenLease = null;
      state.tokenRetryAt = 0;
      state.nextCredentialCheck = null;
    }
  };

  const invalidate = (generation: string) =>
    store.shared((state) => invalidateSession(state, generation));

  const appToken = Effect.fn("TwitchAccount.token")(
    function* () {
      const now = yield* Clock.currentTimeMillis;
      const owner = yield* secureRandomUUID;

      const claim = yield* store.shared((state) => {
        if (!current(state)) return { kind: "stale" } as const;
        const session = state.session;

        if (
          session &&
          session.expiresAt > now + 5_000 &&
          session.validatedAt + policy.hourlyMs > now &&
          validatedGeneration === session.generation
        ) {
          state.nextCredentialCheck = Math.min(
            session.validatedAt + policy.hourlyMs,
            session.expiresAt - 5_000,
          );

          return { kind: "cached", session } as const;
        }

        if (
          state.tokenRetryAt > now ||
          (state.tokenLease && state.tokenLease.until > now)
        )
          return { kind: "busy" } as const;
        state.tokenLease = { owner, until: now + policy.tokenLeaseMs };
        state.nextCredentialCheck = now + policy.tokenLeaseMs;

        return { kind: "claim", session } as const;
      });

      return yield* Match.value(claim).pipe(
        Match.discriminatorsExhaustive("kind")({
          stale: () => new AccountError({ code: "stale" }),
          busy: () => new AccountError({ code: "busy" }),
          cached: ({ session }) => Effect.succeed(session),
          claim: (claim) => {
            const acquire = Effect.fnUntraced(function* () {
              let token = claim.session?.token;

              if (!claim.session || claim.session.expiresAt <= now + 5_000)
                token = (yield* provider.mint).access_token;

              if (!token) return yield* new AccountError({ code: "provider" });
              const validation = yield* provider.validate(token);

              if (
                validation.client_id !== config.identity.twitchClientId ||
                Predicate.isNotUndefined(validation.user_id)
              )
                return yield* new AccountError({ code: "client" });

              if (validation.expires_in <= 5)
                return yield* new AccountError({ code: "client" });
              const completed = yield* Clock.currentTimeMillis;

              const session = {
                token,
                expiresAt: completed + validation.expires_in * 1000,
                validatedAt: completed,
                generation:
                  claim.session?.token === token
                    ? claim.session.generation
                    : owner,
              };

              const accepted = yield* store.shared((state) => {
                if (
                  !current(state) ||
                  state.tokenLease?.owner !== owner ||
                  state.session?.generation !== claim.session?.generation
                )
                  return false;
                state.session = session;
                state.tokenLease = null;
                state.tokenRetryAt = 0;
                state.credentialFailures = 0;
                state.nextCredentialCheck = Math.min(
                  completed + policy.hourlyMs,
                  session.expiresAt - 5_000,
                );

                return true;
              });

              if (!accepted) return yield* new AccountError({ code: "stale" });
              validatedGeneration = session.generation;

              return session;
            });

            return acquire().pipe(
              Effect.tapError(() =>
                store.shared((state) => {
                  if (current(state) && state.tokenLease?.owner === owner) {
                    state.tokenLease = null;
                    state.session = null;
                    state.tokenRetryAt = now + 5_000;
                    state.credentialFailures += 1;
                    state.nextCredentialCheck =
                      state.credentialFailures < 3 ? now + 60_000 : null;
                  }
                }),
              ),
            );
          },
        }),
      );
    },
    (effect) => effect.pipe((effect) => tokenLock.withPermit(effect)),
  );

  const startedAt = yield* Clock.currentTimeMillis;
  yield* store.shared((state) => {
    if (
      current(state) &&
      (Predicate.isNotNull(state.session) ||
        Predicate.isNotNull(state.tokenLease))
    )
      state.nextCredentialCheck = startedAt + 1;
  });

  const credentialAlarm = Effect.fnUntraced(function* () {
    const maintained = yield* store.shared((state) => {
      if (!current(state)) return false;

      const active =
        (Predicate.isNotNull(state.session) ||
          Predicate.isNotNull(state.tokenLease) ||
          state.credentialFailures > 0) &&
        state.credentialFailures < 3;

      if (!active) state.nextCredentialCheck = null;

      return active;
    });

    if (maintained)
      yield* appToken().pipe(
        Effect.catch(() =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            yield* store.shared((state) => {
              if (current(state))
                state.nextCredentialCheck =
                  state.credentialFailures < 3
                    ? Math.max(
                        now + 1,
                        state.tokenLease?.until ??
                          state.nextCredentialCheck ??
                          now + 60_000,
                        state.tokenRetryAt,
                      )
                    : null;
            });
          }),
        ),
        Effect.asVoid,
      );
  });

  return {
    appToken,
    invalidate,
    invalidateSession,
    /** Whether this activation has validated the stored token itself. */
    isValidated: (generation: string) => validatedGeneration === generation,
    maintain: credentialAlarm,
  };
});

export type AppCredentials = Effect.Success<ReturnType<typeof appCredentials>>;
