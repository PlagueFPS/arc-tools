import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { Clock, Effect, Array as Arr, Record as Rec } from "effect";

import { liveSubscription, lifecycleSnapshot, retireId } from "./channels.js";
import type { AccountContext } from "./context.js";
import type { AppCredentials } from "./credentials.js";
import { policy } from "./state.js";

/**
 * Deletes subscriptions the account no longer wants. Each deletion is recorded as
 * an obligation first, so it is retried until Twitch confirms it. A periodic
 * sweep also finds subscriptions that Twitch has and the account does not.
 */
export const subscriptionCleanup = (
  { config, store, provider, rules, gates }: AccountContext,
  { appToken, invalidate, invalidateSession }: AppCredentials,
) => {
  const { current, matchesTarget } = rules;
  const { gated } = gates;

  const deleteObligation = Effect.fnUntraced(function* (
    token: string,
    id: string,
  ) {
    const now = yield* Clock.currentTimeMillis;

    const owner = yield* secureRandomUUID;

    const claim = yield* store.update((state) => {
      const entry = state.revoked[id];

      if (
        !entry ||
        entry.deleteDue === null ||
        state.apiBlockedUntil > now ||
        Arr.some(
          Rec.values(state.subscriptions),
          (record) =>
            !!(
              record.id === id &&
              liveSubscription(record.status) &&
              matchesTarget(state, record)
            ),
        )
      )
        return null;
      state.revoked[id] = { ...entry, deleteClaim: owner };

      return entry.deleteVersion ?? 0;
    });

    if (claim === null) return;

    const credentialGeneration = yield* store.shared((state) =>
      state.session?.token === token ? state.session.generation : null,
    );

    yield* provider.remove(token, id).pipe(
      Effect.tap(() =>
        store.update((state) => {
          const entry = state.revoked[id];

          if (
            entry?.deleteClaim === owner &&
            (entry.deleteVersion ?? 0) === claim
          )
            state.revoked[id] = {
              ...entry,
              deleteDue: null,
              deleteClaim: null,
            };
        }),
      ),
      Effect.catch((error) =>
        store.update((state) => {
          const entry = state.revoked[id];

          if (error.code === "client" && credentialGeneration !== null)
            invalidateSession(state, credentialGeneration);

          if (error.retryAt)
            state.apiBlockedUntil = Math.max(
              state.apiBlockedUntil,
              error.retryAt,
            );

          if (
            entry?.deleteClaim === owner &&
            (entry.deleteVersion ?? 0) === claim
          )
            state.revoked[id] = {
              ...entry,
              deleteDue: Math.max(now + 60_000, state.apiBlockedUntil),
              deleteClaim: null,
            };
        }),
      ),
    );
  });

  const cleanupRemote = Effect.fnUntraced(function* () {
    const now = yield* Clock.currentTimeMillis;

    if (
      !(yield* store.shared(
        (state) =>
          (state.nextCleanupAt !== null && state.nextCleanupAt <= now) ||
          (state.sweepAt !== null && state.sweepAt <= now),
      ))
    )
      return;

    const sweepOwner = yield* secureRandomUUID;

    const work = yield* store.update((state) => {
      const sweep =
        current(state) &&
        state.sweepAt !== null &&
        state.sweepAt <= now &&
        state.apiBlockedUntil <= now &&
        (!state.sweepLease || state.sweepLease.until <= now);

      if (sweep)
        state.sweepLease = {
          owner: sweepOwner,
          until: now + policy.setupLeaseMs,
        };
      else if (state.sweepAt !== null && state.sweepAt <= now)
        state.sweepAt = Math.max(
          now + 1,
          state.apiBlockedUntil,
          (state.sweepLease?.until ?? now) + 1,
        );

      return {
        ids: Arr.map(
          Arr.filter(
            Rec.toEntries(state.revoked),
            ([, entry]) =>
              !!(entry.deleteDue !== null && entry.deleteDue <= now),
          )
            .sort((a, b) => (a[1].deleteDue ?? 0) - (b[1].deleteDue ?? 0))
            .slice(0, 4),
          ([id]) => id,
        ),
        sweep,
        versions: lifecycleSnapshot(state),
      };
    });

    if (!work.ids.length && !work.sweep) return;
    yield* store.update((state) => {
      for (const id of work.ids) {
        const entry = state.revoked[id];

        if (entry)
          state.revoked[id] = {
            ...entry,
            deleteDue: Math.max(now + 60_000, state.apiBlockedUntil),
          };
      }

      if (work.sweep)
        state.sweepAt = Math.max(now + policy.sweepMs, state.apiBlockedUntil);
    });
    yield* Effect.gen(function* () {
      const session = yield* appToken();

      for (const id of work.ids) yield* deleteObligation(session.token, id);

      if (!work.sweep) return;
      const listingAt = yield* Clock.currentTimeMillis;

      const canList = yield* store.shared((state) => {
        state.sweepAt = Math.max(
          listingAt + policy.sweepMs,
          state.apiBlockedUntil,
        );

        return state.apiBlockedUntil <= listingAt;
      });

      if (!canList) return;

      const remote = yield* provider
        .list(session.token)
        .pipe(
          Effect.tapError((error) =>
            error.code === "client"
              ? invalidate(session.generation)
              : Effect.void,
          ),
        );

      for (const record of remote) {
        const id = record.condition.broadcaster_user_id;

        if (
          !id ||
          record.type !== "channel.chat.message" ||
          record.version !== "1" ||
          record.transport.method !== "webhook" ||
          record.transport.callback !== config.callback
        )
          continue;
        yield* gated(
          id,
          Effect.gen(function* () {
            const observedAt = yield* Clock.currentTimeMillis;

            yield* store.update((state) => {
              if (
                !current(state) ||
                state.sweepLease?.owner !== sweepOwner ||
                state.sweepLease.until <= observedAt ||
                lifecycleSnapshot(state) !== work.versions ||
                state.sender?.id !== record.condition.user_id
              )
                return false;
              const life = state.lifecycle[id];

              if (
                life?.kind === "installed" &&
                life.create &&
                life.create.until > now
              )
                return false;

              if (
                Arr.some(
                  Rec.values(state.subscriptions),
                  (local) =>
                    !!(
                      local.id === record.id &&
                      liveSubscription(local.status) &&
                      matchesTarget(state, local)
                    ),
                )
              )
                return false;
              retireId(state, record.id, now);

              return true;
            });
          }),
        );
      }
    }).pipe(
      Effect.catch((error) =>
        store.shared((state) => {
          if (error.retryAt)
            state.apiBlockedUntil = Math.max(
              state.apiBlockedUntil,
              error.retryAt,
            );

          if (work.sweep)
            state.sweepAt = Math.max(now + 60_000, state.apiBlockedUntil);
        }),
      ),
      Effect.ensuring(
        store.shared((state) => {
          if (state.sweepLease?.owner === sweepOwner) state.sweepLease = null;
        }),
      ),
    );
  });

  return { deleteObligation, cleanupRemote };
};

export type SubscriptionCleanup = ReturnType<typeof subscriptionCleanup>;
