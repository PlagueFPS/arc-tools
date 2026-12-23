import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { Clock, Effect, Array as Arr, Record as Rec } from "effect";

import { granted } from "./channels.js";
import { senderScopes, broadcasterScopes } from "./config.js";
import type { AccountContext } from "./context.js";
import type { AppCredentials } from "./credentials.js";
import type { Reconcile } from "./reconcile.js";
import { policy } from "./state.js";

/**
 * Repairs channels whose subscription is missing or broken, one at a time and
 * with growing delays.
 */
export const channelRecovery = (
  { config, store, rules }: AccountContext,
  { appToken, invalidate }: AppCredentials,
  reconcile: Reconcile,
) => {
  const { current, decideChannel } = rules;

  return Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (
      !(yield* store.shared(
        (state) => state.nextRecoveryAt !== null && state.nextRecoveryAt <= now,
      ))
    )
      return;

    const due = yield* store.update((state) =>
      Arr.map(
        Arr.filter(
          Rec.toEntries(state.lifecycle),
          (entry) =>
            !!(
              entry[1].kind === "installed" &&
              entry[1].recovery &&
              entry[1].recovery.due <= now
            ),
        ).sort(
          (a, b) =>
            (a[1].kind === "installed"
              ? (a[1].recovery?.due ?? Infinity)
              : Infinity) -
            (b[1].kind === "installed"
              ? (b[1].recovery?.due ?? Infinity)
              : Infinity),
        ),
        ([id]) => id,
      ),
    );

    for (const id of due) {
      const started = yield* Clock.currentTimeMillis;
      const owner = yield* secureRandomUUID;

      const claim = yield* store.update((state) => {
        const life = state.lifecycle[id];

        if (
          !current(state) ||
          life?.kind !== "installed" ||
          !life.recovery ||
          life.recovery.due > started
        )
          return null;

        if (state.setupLease && state.setupLease.until > started) {
          state.lifecycle[id] = {
            ...life,
            recovery: { ...life.recovery, due: state.setupLease.until + 1 },
          };

          return null;
        }

        const base =
          policy.recoveryMs[Math.min(life.recovery.stage, 2)] ?? 900_000;

        const jitter =
          0.9 +
          ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) / 4294967295) *
            0.2;

        const sender =
          state.apiBlockedUntil <= started &&
          state.sender &&
          granted(state, state.sender.id, senderScopes) &&
          granted(state, id, broadcasterScopes) &&
          config.webhookReady
            ? state.sender.id
            : null;

        state.lifecycle[id] = {
          ...life,
          recovery: {
            due: Math.max(
              started + Math.round(base * jitter),
              state.apiBlockedUntil,
            ),
            stage:
              sender === null
                ? life.recovery.stage
                : Math.min(2, life.recovery.stage + 1),
          },
        };

        if (sender === null) return null;
        state.setupLease = {
          owner,
          until: started + policy.setupLeaseMs,
          revision: config.revision,
          generation: state.authGeneration,
        };

        return {
          generation: state.authGeneration,
          sender,
          installation: life.id,
        };
      });

      if (!claim) continue;
      yield* Effect.gen(function* () {
        const session = yield* appToken();
        yield* reconcile(
          owner,
          session.token,
          claim.sender,
          [id],
          claim.generation,
        ).pipe(
          Effect.tapError((error) =>
            error.code === "client"
              ? invalidate(session.generation)
              : Effect.void,
          ),
        );
      }).pipe(
        Effect.catch((error) =>
          store.update((state) => {
            if (error.retryAt)
              state.apiBlockedUntil = Math.max(
                state.apiBlockedUntil,
                error.retryAt,
              );
          }),
        ),
        Effect.ensuring(
          store.update((state) => {
            if (state.setupLease?.owner === owner) state.setupLease = null;
            const life = state.lifecycle[id];

            if (life?.kind !== "installed" || life.id !== claim.installation)
              return;

            if (decideChannel(state, id).kind === "ready")
              state.lifecycle[id] = { ...life, recovery: null };
            else if (life.recovery && state.apiBlockedUntil > life.recovery.due)
              state.lifecycle[id] = {
                ...life,
                recovery: { ...life.recovery, due: state.apiBlockedUntil },
              };
          }),
        ),
      );
    }
  });
};
