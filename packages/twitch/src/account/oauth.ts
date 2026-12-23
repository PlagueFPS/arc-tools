import { digest } from "@arctools/utils/http";
import { Clock, Effect, Schema, Array as Arr, Option } from "effect";

import { AccountError, InstallationId, OAuthCompletion } from "../contracts.js";
import { retireId } from "./channels.js";
import type { AccountContext } from "./context.js";
import type { AccountStatusEffect } from "./status.js";

/** Completes an authorization that setup requested, and stores what was granted. */
export const completeOAuthOperation = (
  { config, store, provider, rules }: AccountContext,
  status: AccountStatusEffect,
) => {
  const { current } = rules;

  return Effect.fn("TwitchAccount.oauth")(function* (input: OAuthCompletion) {
    const valid = yield* Schema.decodeEffect(OAuthCompletion)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    const now = yield* Clock.currentTimeMillis;
    const hash = yield* digest(valid.state);

    const state = yield* store.update((account) => {
      const found = Arr.findFirst(
        account.oauth,
        (entry) => entry.digest === hash,
      );

      account.oauth = Arr.filter(
        account.oauth,
        (entry) => !!(entry.digest !== hash && entry.expiresAt > now),
      );

      return found;
    });

    if (
      Option.isNone(state) ||
      state.value.expiresAt <= now ||
      state.value.operator !== valid.operator ||
      state.value.revision !== config.revision
    )
      return yield* new AccountError({ code: "state" });
    const token = yield* provider.exchange(valid.code);
    const grant = yield* provider.validate(token.access_token);

    if (grant.client_id !== config.identity.twitchClientId)
      return yield* new AccountError({ code: "client" });

    if (
      grant.user_id !== state.value.userId ||
      grant.login !== state.value.login ||
      grant.expires_in <= 0
    )
      return yield* new AccountError({ code: "identity" });

    if (
      !Arr.every(state.value.scopes, (scope) => !!grant.scopes?.includes(scope))
    )
      return yield* new AccountError({ code: "scopes" });
    const completed = yield* Clock.currentTimeMillis;

    const saved = yield* store.update((account) => {
      if (
        !current(account) ||
        completed >= state.value.expiresAt ||
        account.authGeneration !== state.value.generation ||
        (account.lifecycle[state.value.userId]?.sequence ?? 0) !==
          state.value.removalSequence
      )
        return false;
      const priorLife = account.lifecycle[state.value.userId];

      if (
        priorLife?.kind === "removed" &&
        state.value.roles.includes("broadcaster")
      )
        account.lifecycle[state.value.userId] = {
          kind: "installed",
          // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The atomic state-update callback allocates a fresh secure ID synchronously for each new installation.
          id: InstallationId.make(crypto.randomUUID()),
          negative: null,
          sequence: priorLife.sequence,
          version: 0,
          create: null,
          recovery: { due: completed + 1, stage: 0 },
        };

      if (
        priorLife?.kind === "installed" &&
        state.value.roles.includes("broadcaster")
      ) {
        const old = account.subscriptions[state.value.userId];

        if (old) retireId(account, old.id, completed);
        delete account.subscriptions[state.value.userId];
        account.lifecycle[state.value.userId] = {
          ...priorLife,
          negative: null,
          version: priorLife.version + 1,
          create: null,
          recovery: { due: completed + 1, stage: 0 },
        };
      }

      if (
        priorLife?.kind === "removed" &&
        state.value.roles.includes("broadcaster")
      )
        account.enrollments = Arr.filter(
          account.enrollments,
          (entry) =>
            !!(
              (entry.phase.kind !== "member" && entry.phase.kind !== "left") ||
              entry.phase.broadcasterId !== state.value.userId
            ),
        );

      account.grants[state.value.userId] = [...state.value.scopes];

      return true;
    });

    if (!saved) return yield* new AccountError({ code: "state" });

    return yield* status;
  });
};
