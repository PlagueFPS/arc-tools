import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { Context, Clock, Effect, Layer } from "effect";

import { TwitchAccount } from "../contracts.js";
import { TwitchProvider } from "../provider.js";
import { channelRules } from "./channels.js";
import { subscriptionCleanup } from "./cleanup.js";
import type { AccountConfig } from "./config.js";
import type { AccountContext } from "./context.js";
import { appCredentials } from "./credentials.js";
import { dispatchOperation } from "./dispatch.js";
import { enrollmentOperations } from "./enrollment.js";
import { channelGates } from "./gates.js";
import { completeOAuthOperation } from "./oauth.js";
import { reconcileSubscriptions } from "./reconcile.js";
import { channelRecovery } from "./recovery.js";
import { setupOperation } from "./setup.js";
import { prepareState } from "./startup.js";
import { AccountStore, reclaim } from "./state.js";
import { accountStatus } from "./status.js";
import { observeSubscriptionOperation } from "./subscription.js";

/**
 * The Twitch account: one sender, its credentials and every channel it serves.
 * This file only wires the operations together. Each lives in its own file
 * here, and `state.ts` defines what they store.
 */
export const makeAccount = Effect.fnUntraced(function* (config: AccountConfig) {
  const context: AccountContext = {
    config,
    store: yield* AccountStore,
    provider: yield* TwitchProvider,
    rules: channelRules(config),
    gates: channelGates(),
  };

  const { store } = context;
  const instance = yield* secureRandomUUID;
  yield* prepareState(context);
  const credentials = yield* appCredentials(context);
  const status = accountStatus(context, credentials);
  const cleanup = subscriptionCleanup(context, credentials);
  const reconcile = reconcileSubscriptions(context, cleanup);
  const repairMemberships = channelRecovery(context, credentials, reconcile);

  const alarm = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;

    const due = yield* store.shared(
      (state) => state.nextCleanupAt !== null && state.nextCleanupAt <= now,
    );

    if (due) yield* store.update((state) => reclaim(state, now));
    yield* credentials.maintain();
    yield* repairMemberships();
    yield* cleanup.cleanupRemote();
  });

  return {
    enrollment: enrollmentOperations(context),
    service: TwitchAccount.of({
      dispatch: dispatchOperation(context, credentials, instance),
      setup: setupOperation(context, credentials, status, reconcile),
      status,
      completeOAuth: completeOAuthOperation(context, status),
      observeSubscription: observeSubscriptionOperation(context),
    }),
    credentialAlarm: alarm,
  };
});

export const accountLayer = (config: AccountConfig) =>
  Layer.effect(
    TwitchAccount,
    makeAccount(config).pipe(Effect.map((account) => account.service)),
  );

export class AccountService extends Context.Service<
  AccountService,
  Effect.Success<ReturnType<typeof makeAccount>>
>()("@arctools/AccountService") {}

export const accountServiceLayer = (config: AccountConfig) =>
  Layer.effect(AccountService, makeAccount(config));
