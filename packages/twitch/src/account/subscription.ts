import {
  Clock,
  Effect,
  Option,
  Predicate,
  Schema,
  Struct,
  Array as Arr,
} from "effect";

import {
  AccountError,
  type SubscriptionAdmission,
  SubscriptionDelivery,
} from "../contracts.js";
import { liveSubscription, renameChannel } from "./channels.js";
import type { AccountContext } from "./context.js";
import {
  type AccountState,
  desiredChannels,
  isAuthorizationLoss,
} from "./state.js";

/**
 * Applies what a webhook delivery says about its subscription, and answers
 * whether the channel is known and may run commands.
 */
export const observeSubscriptionOperation = ({
  config,
  store,
  rules,
  gates,
  elevated,
}: AccountContext) => {
  const {
    current,
    matchesTarget,
    decideChannel,
    removeChannel,
    revokeSubscription,
  } = rules;

  const { gated } = gates;

  /** The usual delivery: the stored subscription works, and Twitch agrees. */
  const confirmsStored = (state: AccountState, input: SubscriptionDelivery) => {
    const record = state.subscriptions[input.broadcasterId];

    return (
      Predicate.isNotUndefined(record) &&
      record.id === input.id &&
      matchesTarget(state, record) &&
      !state.revoked[record.id] &&
      liveSubscription(record.status) &&
      liveSubscription(input.status)
    );
  };

  const observe = (
    state: AccountState,
    delivery: SubscriptionDelivery,
    now: number,
  ): SubscriptionAdmission => {
    const { broadcasterLogin } = delivery;
    const input = Struct.omit(delivery, ["broadcasterLogin", "senderElevated"]);

    if (
      state.sender?.id !== input.senderId ||
      !Arr.some(
        desiredChannels(state, config.identity.senderKind),
        (channel) => channel.id === input.broadcasterId,
      )
    )
      return { kind: "unknown" };

    if (
      input.binding !== config.subscriptionBinding ||
      input.callback !== config.callback
    )
      return { kind: "observed" };

    if (Predicate.isNotUndefined(broadcasterLogin))
      renameChannel(state, input.broadcasterId, broadcasterLogin);

    const authority = state.lifecycle[input.broadcasterId];

    const retained =
      authority?.kind === "installed" ? authority.negative : null;

    if (isAuthorizationLoss(input.status) && retained?.id === input.id) {
      removeChannel(state, input.broadcasterId, now);

      return { kind: "observed" };
    }

    const record = state.subscriptions[input.broadcasterId];
    const confirmed = record?.id === input.id && matchesTarget(state, record);
    const retired = state.revoked[input.id];

    if (record && record.id !== input.id && (!retired || retired.until <= now))
      return { kind: "observed" };

    if (liveSubscription(input.status)) {
      if (
        !state.revoked[input.id] &&
        confirmed &&
        liveSubscription(record.status)
      )
        state.subscriptions[input.broadcasterId] = {
          ...record,
          status: record.status === "enabled" ? "enabled" : input.status,
        };

      const life = state.lifecycle[input.broadcasterId];

      if (
        confirmed &&
        decideChannel(state, input.broadcasterId).kind === "ready" &&
        life?.kind === "installed"
      ) {
        state.lifecycle[input.broadcasterId] = { ...life, recovery: null };

        return {
          kind: "ready",
          source: { installationId: life.id, subscriptionId: input.id },
        };
      }

      return { kind: "observed" };
    }

    if (confirmed) revokeSubscription(state, input, now);

    return { kind: "observed" };
  };

  /** The sender's own messages show whether it is a moderator or VIP. */
  const noteStanding = (
    { senderElevated }: SubscriptionDelivery,
    admission: SubscriptionAdmission,
  ) => {
    if (admission.kind !== "ready" || senderElevated === undefined) return;
    const { installationId } = admission.source;

    if (senderElevated) elevated.add(installationId);
    else elevated.delete(installationId);
  };

  return Effect.fn("TwitchAccount.subscription")(function* (
    input: SubscriptionDelivery,
  ) {
    const valid = yield* Schema.decodeEffect(SubscriptionDelivery)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    const clock = yield* Clock.Clock;

    // Confirming a stored subscription is one atomic step that cannot disturb
    // other work on the channel, so it does not wait for a reply being sent.
    const confirmed = yield* store.update((state) =>
      confirmsStored(state, valid)
        ? Option.some(observe(state, valid, clock.currentTimeMillisUnsafe()))
        : Option.none(),
    );

    if (Option.isSome(confirmed)) {
      noteStanding(valid, confirmed.value);

      return confirmed.value;
    }

    // Anything else may depend on a create or removal that is still running.
    const admission = yield* gated(
      valid.broadcasterId,
      store.update((state) =>
        current(state)
          ? Option.some(observe(state, valid, clock.currentTimeMillisUnsafe()))
          : Option.none(),
      ),
    );

    return yield* Option.match(admission, {
      onNone: () => new AccountError({ code: "stale" }),
      onSome: (value) => {
        noteStanding(valid, value);

        return Effect.succeed(value);
      },
    });
  });
};
