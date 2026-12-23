import {
  Clock,
  Effect,
  Result,
  Predicate,
  Array as Arr,
  Option,
  Record as Rec,
} from "effect";

import { AccountError } from "../contracts.js";
import type { Subscription } from "../provider.js";
import { BroadcasterId } from "../schemas.js";
import {
  granted,
  liveSubscription,
  lifecycleSnapshot,
  retireId,
  recover,
} from "./channels.js";
import type { SubscriptionCleanup } from "./cleanup.js";
import { senderScopes, broadcasterScopes } from "./config.js";
import type { AccountContext } from "./context.js";
import {
  type AccountState,
  desiredChannels,
  isAuthorizationLoss,
  policy,
} from "./state.js";

/**
 * Makes Twitch's subscriptions match the channels the account wants: retires
 * stale ones, then creates the missing ones. The caller holds the setup lease.
 */
export const reconcileSubscriptions = (
  { config, store, provider, rules, gates }: AccountContext,
  { deleteObligation }: SubscriptionCleanup,
) => {
  const {
    matchesTarget,
    decideChannel,
    ownsSetup,
    removeChannel,
    revokeSubscription,
  } = rules;

  const { gated, gatedChannels } = gates;

  return Effect.fnUntraced(function* (
    owner: string,
    token: string,
    sender: string,
    channels: readonly string[],
    generation: number,
  ) {
    const assertOwner = Effect.fnUntraced(function* () {
      const now = yield* Clock.currentTimeMillis;

      const valid = yield* store.update((state) =>
        ownsSetup(state, owner, generation, now),
      );

      if (!valid) return yield* new AccountError({ code: "stale" });
      const blocked = yield* store.shared((state) => state.apiBlockedUntil);

      if (blocked > now)
        return yield* new AccountError({ code: "provider", retryAt: blocked });
    });

    const sameRemote = (
      record: AccountState["subscriptions"][string],
      subscription: Subscription,
    ) =>
      subscription.id === record.id &&
      subscription.type === "channel.chat.message" &&
      subscription.version === "1" &&
      subscription.transport.method === "webhook" &&
      subscription.transport.callback === record.callback &&
      subscription.condition.broadcaster_user_id === record.broadcasterId &&
      subscription.condition.user_id === record.senderId;

    const retire = Effect.fnUntraced(function* (id: string) {
      const clock = yield* Clock.Clock;

      const broadcaster = yield* store.update(
        (state) =>
          Option.getOrUndefined(
            Arr.findFirst(
              Rec.values(state.subscriptions),
              (record) => !!(record.id === id),
            ),
          )?.broadcasterId ??
          Option.getOrUndefined(
            Arr.findFirst(remote, (record) => !!(record.id === id)),
          )?.condition.broadcaster_user_id ??
          id,
      );

      const retired = yield* gated(
        broadcaster,
        store.update((state) => {
          const now = clock.currentTimeMillisUnsafe();

          if (!ownsSetup(state, owner, generation, now)) return false;
          retireId(state, id, now);

          for (const [channel, record] of Rec.toEntries(state.subscriptions))
            if (record.id === id) {
              const life = state.lifecycle[channel];

              if (life?.kind === "installed" && matchesTarget(state, record))
                state.lifecycle[channel] = {
                  ...life,
                  negative: {
                    ...record,
                    broadcasterId: BroadcasterId.make(record.broadcasterId),
                  },
                };
              delete state.subscriptions[channel];
              recover(state, channel, now);
            }

          return true;
        }),
      );

      if (!retired) return yield* new AccountError({ code: "stale" });

      if (channels.includes(broadcaster)) {
        yield* assertOwner();
        yield* deleteObligation(token, id);
      }
    });

    yield* assertOwner();

    const snapshot = yield* store.update((state) => ({
      versions: lifecycleSnapshot(state),
      channels: Rec.keys(state.lifecycle),
    }));

    const versions = snapshot.versions;
    const remote = yield* provider.list(token);
    const clock = yield* Clock.Clock;

    const cleanup = yield* gatedChannels(
      [
        ...snapshot.channels,
        ...Arr.flatMap(remote, (record) =>
          record.condition.broadcaster_user_id
            ? [record.condition.broadcaster_user_id]
            : [],
        ),
      ],
      store.update((state) => {
        const now = clock.currentTimeMillisUnsafe();

        if (
          !ownsSetup(state, owner, generation, now) ||
          lifecycleSnapshot(state) !== versions
        )
          return Option.none<readonly string[]>();
        const ids: string[] = [];

        for (const subscription of remote) {
          const managed =
            subscription.type === "channel.chat.message" &&
            subscription.version === "1" &&
            subscription.transport.method === "webhook" &&
            !!subscription.condition.broadcaster_user_id &&
            !!subscription.condition.user_id &&
            Predicate.isNotUndefined(subscription.transport.callback);

          if (!managed) continue;
          const channel = subscription.condition.broadcaster_user_id ?? "";
          const record = state.subscriptions[channel];

          const owned =
            state.revoked[subscription.id]?.deleteDue != null ||
            Arr.some(
              Rec.values(state.subscriptions),
              (local) => !!sameRemote(local, subscription),
            );

          const currentBinding =
            subscription.transport.callback === config.callback &&
            subscription.condition.user_id === state.sender?.id;

          if (!owned && !currentBinding) continue;

          if (
            record &&
            sameRemote(record, subscription) &&
            matchesTarget(state, record) &&
            isAuthorizationLoss(subscription.status)
          )
            revokeSubscription(
              state,
              { ...record, status: subscription.status },
              now,
            );

          if (
            record &&
            sameRemote(record, subscription) &&
            matchesTarget(state, record) &&
            !state.revoked[record.id] &&
            liveSubscription(record.status) &&
            liveSubscription(subscription.status)
          ) {
            state.subscriptions[channel] = {
              ...record,
              status:
                record.status === "enabled" ? "enabled" : subscription.status,
            };
          } else ids.push(subscription.id);
        }

        for (const record of Rec.values(state.subscriptions)) {
          if (
            !matchesTarget(state, record) ||
            !liveSubscription(record.status) ||
            state.revoked[record.id] ||
            !Arr.some(
              remote,
              (subscription) => !!sameRemote(record, subscription),
            )
          )
            ids.push(record.id);
        }

        return Option.some(Arr.dedupe(ids));
      }),
    );

    if (Option.isNone(cleanup))
      return yield* new AccountError({ code: "stale" });

    for (const id of cleanup.value) yield* retire(id);

    for (const channel of channels) {
      const now = yield* Clock.currentTimeMillis;

      const action = yield* store.update((state) => {
        if (!ownsSetup(state, owner, generation, now)) return "stale";

        if (
          !state.sender ||
          !granted(state, state.sender.id, senderScopes) ||
          !granted(state, channel, broadcasterScopes) ||
          !Arr.some(
            desiredChannels(state, config.identity.senderKind),
            (entry) => !!(entry.id === channel),
          )
        )
          return "keep";

        return decideChannel(state, channel).confirmed ? "keep" : "create";
      });

      if (action === "stale") return yield* new AccountError({ code: "stale" });

      if (action === "keep") continue;
      yield* gated(
        channel,
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis;

          const intent = yield* store.update((state) => {
            const life = state.lifecycle[channel];

            if (
              !ownsSetup(state, owner, generation, started) ||
              state.apiBlockedUntil > started ||
              life?.kind !== "installed" ||
              !Arr.some(
                desiredChannels(state, config.identity.senderKind),
                (entry) => !!(entry.id === channel),
              )
            )
              return null;
            state.lifecycle[channel] = {
              ...life,
              version: life.version + 1,
              create: { owner, until: started + policy.tokenLeaseMs },
            };
            state.sweepAt ??= started + policy.sweepMs;

            return life.id;
          });

          if (!intent) return;

          const result = yield* provider
            .create(token, channel, sender)
            .pipe(Effect.result);

          const completed = yield* Clock.currentTimeMillis;

          const accepted = yield* store.update((state) => {
            const life = state.lifecycle[channel];

            const owns =
              ownsSetup(state, owner, generation, completed) &&
              life?.kind === "installed" &&
              life.id === intent &&
              life.create?.owner === owner &&
              life.create.until > completed;

            if (life?.kind === "installed" && life.create?.owner === owner)
              state.lifecycle[channel] = {
                ...life,
                version: life.version + 1,
                create: null,
              };

            if (Result.isSuccess(result) && result.success.kind === "created") {
              const record = result.success.subscription;

              if (
                owns &&
                record.broadcasterId === channel &&
                matchesTarget(state, record) &&
                !state.revoked[record.id]
              ) {
                state.subscriptions[channel] = record;
                const priorLife = state.lifecycle[channel];

                if (priorLife?.kind === "installed")
                  state.lifecycle[channel] = { ...priorLife, negative: null };
                const currentLife = state.lifecycle[channel];

                if (
                  currentLife?.kind === "installed" &&
                  record.status === "enabled"
                )
                  state.lifecycle[channel] = { ...currentLife, recovery: null };
              } else {
                if (
                  owns &&
                  state.revoked[record.id]?.reason ===
                    "authorization-revoked" &&
                  matchesTarget(state, record)
                )
                  removeChannel(state, channel, completed);
                retireId(state, record.id, completed);
              }
            }

            if (Result.isFailure(result) && result.failure.retryAt)
              state.apiBlockedUntil = Math.max(
                state.apiBlockedUntil,
                result.failure.retryAt,
              );

            return owns;
          });

          if (Result.isFailure(result)) return yield* result.failure;

          if (!accepted) return yield* new AccountError({ code: "stale" });
        }),
      );
    }
  });
};

export type Reconcile = ReturnType<typeof reconcileSubscriptions>;
