import { Clock, Effect, Array as Arr, Record as Rec } from "effect";

import { InstallationId } from "../contracts.js";
import { granted } from "./channels.js";
import { broadcasterScopes, senderScopes } from "./config.js";
import type { AccountContext } from "./context.js";
import {
  type AccountState,
  desiredChannels,
  isAuthorizationLoss,
  policy,
} from "./state.js";

/**
 * Applies a changed configuration. Twitch ties a grant to the application that
 * asked for it, so grants survive every change except a new client ID. What the
 * old configuration started is dropped, and channels whose subscription no
 * longer matches are recovered.
 */
const applyConfiguration = (
  { config, rules }: AccountContext,
  state: AccountState,
  now: number,
) => {
  const { identity } = config;
  const sameClient = state.clientId === identity.twitchClientId;

  state.revision = config.revision;
  state.clientId = identity.twitchClientId;
  state.authGeneration += 1;
  state.oauth = [];
  state.repair = { kind: "idle" };
  state.session = null;
  state.setupLease = null;
  state.tokenLease = null;
  state.tokenRetryAt = 0;
  state.credentialFailures = 0;
  state.nextCredentialCheck = null;
  state.enrollments = Arr.map(state.enrollments, (entry) => {
    if (entry.phase.kind === "left") return entry;

    return sameClient && entry.phase.kind === "member"
      ? { ...entry, revision: config.revision }
      : {
          ...entry,
          phase: { kind: "failed", reason: "authorization-required" },
        };
  });

  if (!sameClient) {
    state.sender = null;
    state.channels = [];
    state.grants = {};

    return;
  }

  if (state.sender?.login !== identity.senderLogin) state.sender = null;
  state.channels = Arr.filter(state.channels, (channel) =>
    identity.channelLogins.includes(channel.login),
  );

  if (!state.sender || !granted(state, state.sender.id, senderScopes)) return;

  for (const { id } of desiredChannels(state, identity.senderKind)) {
    const life = state.lifecycle[id];
    const { kind } = rules.decideChannel(state, id);

    if (
      life?.kind === "installed" &&
      granted(state, id, broadcasterScopes) &&
      (kind === "pending" || kind === "repair-required")
    )
      state.lifecycle[id] = { ...life, recovery: { due: now + 1, stage: 0 } };
  }
};

/**
 * Brings stored state up to date before the account serves requests: applies a
 * changed configuration, and gives older records the channel lifecycle.
 */
export const prepareState = Effect.fnUntraced(function* (
  context: AccountContext,
) {
  const { config, store, rules } = context;
  const { current, revokeSubscription } = rules;

  const applied = yield* store.shared(
    (state) => current(state) && state.clientId !== null,
  );

  if (!applied) {
    const now = yield* Clock.currentTimeMillis;
    yield* store.update((state) => {
      if (!current(state)) applyConfiguration(context, state, now);
      else state.clientId = config.identity.twitchClientId;
    });
  }

  const startedMigrationAt = yield* Clock.currentTimeMillis;

  if ((yield* store.shared((state) => state.lifecycleVersion)) < 1)
    yield* store.update((state) => {
      state.lifecycleVersion = 1;

      for (const channel of desiredChannels(
        state,
        config.identity.senderKind,
      )) {
        if (!state.lifecycle[channel.id])
          state.lifecycle[channel.id] = {
            kind: "installed",
            // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The atomic state-update callback allocates a fresh secure ID synchronously for each new installation.
            id: InstallationId.make(crypto.randomUUID()),
            negative: null,
            sequence: 0,
            version: 0,
            create: null,
            recovery:
              state.subscriptions[channel.id]?.status === "enabled"
                ? null
                : { due: startedMigrationAt + 1, stage: 0 },
          };
      }

      state.repair = { kind: "idle" };

      if (state.sender) state.sweepAt ??= startedMigrationAt + policy.sweepMs;

      for (const record of Rec.values(state.subscriptions))
        if (
          isAuthorizationLoss(record.status) &&
          !granted(state, record.broadcasterId, broadcasterScopes)
        )
          revokeSubscription(state, record, startedMigrationAt);
    });
});
