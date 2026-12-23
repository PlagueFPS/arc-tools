import { Clock, Effect, Predicate, Schema, Array as Arr } from "effect";

import {
  AccountError,
  type ChatSource,
  SubscriptionDelivery,
} from "../contracts.js";
import { liveSubscription, renameChannel } from "./channels.js";
import type { AccountContext } from "./context.js";
import { desiredChannels, isAuthorizationLoss } from "./state.js";

/**
 * Applies what a webhook delivery says about its subscription. Returns the chat
 * source when the channel may run commands, or null.
 */
export const observeSubscriptionOperation = ({
  config,
  store,
  rules,
  gates,
}: AccountContext) => {
  const {
    current,
    matchesTarget,
    decideChannel,
    removeChannel,
    revokeSubscription,
  } = rules;

  const { gated } = gates;

  return Effect.fn("TwitchAccount.subscription")(function* (
    input: SubscriptionDelivery,
  ) {
    const { broadcasterLogin, ...valid } = yield* Schema.decodeEffect(
      SubscriptionDelivery,
    )(input).pipe(Effect.mapError(() => new AccountError({ code: "input" })));

    const clock = yield* Clock.Clock;

    return yield* gated(
      valid.broadcasterId,
      store.update((state): ChatSource | null => {
        const now = clock.currentTimeMillisUnsafe();

        if (!current(state)) return null;

        if (
          valid.binding !== config.subscriptionBinding ||
          valid.callback !== config.callback ||
          state.sender?.id !== valid.senderId ||
          !Arr.some(
            desiredChannels(state, config.identity.senderKind),
            (channel) => !!(channel.id === valid.broadcasterId),
          )
        )
          return null;

        if (Predicate.isNotUndefined(broadcasterLogin))
          renameChannel(state, valid.broadcasterId, broadcasterLogin);

        const authority = state.lifecycle[valid.broadcasterId];

        const retained =
          authority?.kind === "installed" ? authority.negative : null;

        if (isAuthorizationLoss(valid.status) && retained?.id === valid.id) {
          removeChannel(state, valid.broadcasterId, now);

          return null;
        }

        const record = state.subscriptions[valid.broadcasterId];

        const confirmed =
          record?.id === valid.id && matchesTarget(state, record);

        const retired = state.revoked[valid.id];

        if (
          record &&
          record.id !== valid.id &&
          (!retired || retired.until <= now)
        )
          return null;

        if (liveSubscription(valid.status)) {
          if (
            !state.revoked[valid.id] &&
            confirmed &&
            liveSubscription(record.status)
          )
            state.subscriptions[valid.broadcasterId] = {
              ...record,
              status: record.status === "enabled" ? "enabled" : valid.status,
            };

          const life = state.lifecycle[valid.broadcasterId];

          if (
            confirmed &&
            decideChannel(state, valid.broadcasterId).kind === "ready" &&
            life?.kind === "installed"
          ) {
            state.lifecycle[valid.broadcasterId] = {
              ...life,
              recovery: null,
            };

            return { installationId: life.id, subscriptionId: valid.id };
          }

          return null;
        }

        if (confirmed) revokeSubscription(state, valid, now);

        return null;
      }),
    );
  });
};
