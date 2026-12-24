import {
  Clock,
  Effect,
  Predicate,
  Array as Arr,
  Option,
  Record as Rec,
} from "effect";

import { AccountError, type AccountStatus } from "../contracts.js";
import { granted } from "./channels.js";
import { senderScopes, broadcasterScopes } from "./config.js";
import type { AccountContext } from "./context.js";
import type { AppCredentials } from "./credentials.js";
import { desiredChannels, draft, policy, reclaim } from "./state.js";

/** Reports setup, authorization and subscription state for the operator. It changes nothing. */
export const accountStatus = (
  { config, store, rules }: AccountContext,
  { isValidated }: AppCredentials,
) => {
  const { decideChannel } = rules;

  return Effect.gen(function* (): Effect.fn.Return<
    AccountStatus,
    AccountError
  > {
    const now = yield* Clock.currentTimeMillis;

    // Reports what the next cleanup will leave, without saving it.
    const state = draft(yield* store.read);
    reclaim(state, now);

    if (state.revision !== config.revision)
      return yield* new AccountError({ code: "stale" });

    const decisions = Arr.map(
      desiredChannels(state, config.identity.senderKind),
      (channel) => decideChannel(state, channel.id),
    );

    const channels = Arr.map(
      desiredChannels(state, config.identity.senderKind),
      (channel, index) => ({
        ...channel,
        authorized: granted(state, channel.id, broadcasterScopes),
        subscription: decisions[index]?.subscription ?? "missing",
      }),
    );

    const sender = state.sender && {
      ...state.sender,
      authorized: granted(state, state.sender.id, senderScopes),
    };

    const setup: AccountStatus["setup"] = !sender
      ? "unresolved"
      : (Option.getOrUndefined(
          Arr.findFirst(
            [
              "unresolved",
              "repair-required",
              "authorization-required",
              "ingress-required",
              "pending",
            ] satisfies AccountStatus["setup"][],
            (kind) =>
              !!Arr.some(decisions, (decision) => !!(decision.kind === kind)),
          ),
        ) ?? "ready");

    return {
      stage: config.identity.stage,
      revision: state.revision,
      setup,
      sender,
      channels,
      credential: Predicate.isNull(state.session)
        ? "absent"
        : isValidated(state.session.generation) &&
            state.session.expiresAt > now &&
            state.session.validatedAt + policy.hourlyMs > now
          ? "valid"
          : "validation-required",
      attempts: Rec.keys(state.attempts).length,
      credentialCheckAt: state.session?.validatedAt ?? null,
    } satisfies AccountStatus;
  });
};

export type AccountStatusEffect = ReturnType<typeof accountStatus>;
