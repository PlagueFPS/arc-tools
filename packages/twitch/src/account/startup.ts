import { Clock, Effect, Array as Arr, Record as Rec } from "effect";

import { InstallationId } from "../contracts.js";
import { granted } from "./channels.js";
import { broadcasterScopes } from "./config.js";
import type { AccountContext } from "./context.js";
import { desiredChannels, isAuthorizationLoss, policy } from "./state.js";

/**
 * Brings stored state up to date before the account serves requests: a changed
 * configuration drops its credentials and grants, and older records gain the
 * channel lifecycle.
 */
export const prepareState = Effect.fnUntraced(function* ({
  config,
  store,
  rules,
}: AccountContext) {
  const { current, revokeSubscription } = rules;

  if (!(yield* store.shared(current)))
    yield* store.update((state) => {
      if (!current(state)) {
        state.revision = config.revision;
        state.authGeneration += 1;
        state.sender = null;
        state.channels = [];
        state.grants = {};
        state.oauth = [];
        state.enrollments = Arr.map(state.enrollments, (entry) =>
          entry.phase.kind === "left"
            ? entry
            : {
                ...entry,
                phase: { kind: "failed", reason: "authorization-required" },
              },
        );
        state.repair = { kind: "idle" };
        state.session = null;
        state.setupLease = null;
        state.tokenLease = null;
        state.tokenRetryAt = 0;
        state.credentialFailures = 0;
        state.nextCredentialCheck = null;
      }
    });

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
