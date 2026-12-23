import * as Cloudflare from "@alchemy.run/cloudflare";
import { Context, Effect, Layer, Schema } from "effect";

import {
  AccountError,
  SubscriptionAdmission,
  AccountStatus,
  DispatchOutcome,
  SetupResult,
  EnrollmentStatus,
} from "../contracts.js";
import { TwitchProvider } from "../provider.js";
import { AccountService, accountServiceLayer } from "./account.js";
import { accountStorageLayer } from "./storage.js";

/**
 * What the account Durable Object answers. Results cross the object boundary
 * encoded, and failures as values; `client.ts` turns both back.
 */
export const makeAccountRpc = Effect.fnUntraced(function* (
  config: Parameters<typeof accountServiceLayer>[0],
  provider: typeof TwitchProvider.Service,
) {
  const { storage } = yield* Cloudflare.DurableObjectState;

  const account = yield* AccountService.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This Worker or Durable Object adapter is the composition root for its runtime services.
    Effect.provide(
      accountServiceLayer(config).pipe(
        Layer.provide(accountStorageLayer(storage)),
      ),
    ),
    Effect.provideService(TwitchProvider, provider),
  );

  const reply = Effect.fnUntraced(function* <A, I>(
    effect: Effect.Effect<A, AccountError>,
    schema: Schema.Codec<A, I>,
  ) {
    return yield* effect.pipe(
      Effect.flatMap(Schema.encodeEffect(schema)),
      Effect.map((value) => ({ kind: "success", value }) as const),
      Effect.catchTags({
        AccountError: (error) =>
          Effect.succeed({ kind: "failure", code: error.code } as const),
        SchemaError: () =>
          Effect.succeed({ kind: "failure", code: "input" } as const),
      }),
    );
  });

  return {
    dispatch: (input: Parameters<typeof account.service.dispatch>[0]) =>
      reply(account.service.dispatch(input), DispatchOutcome),
    setup: (operator: string) =>
      reply(account.service.setup(operator), SetupResult),
    completeOAuth: (
      input: Parameters<typeof account.service.completeOAuth>[0],
    ) => reply(account.service.completeOAuth(input), AccountStatus),
    status: () => reply(account.service.status, AccountStatus),
    observeSubscription: (
      input: Parameters<typeof account.service.observeSubscription>[0],
    ) =>
      reply(account.service.observeSubscription(input), SubscriptionAdmission),
    beginEnrollment: (input: Parameters<typeof account.enrollment.begin>[0]) =>
      reply(account.enrollment.begin(input), Schema.String),
    completeEnrollment: (
      input: Parameters<typeof account.enrollment.complete>[0],
    ) => reply(account.enrollment.complete(input), EnrollmentStatus),
    leaveEnrollment: (
      session: Parameters<typeof account.enrollment.leave>[0],
    ) => reply(account.enrollment.leave(session), EnrollmentStatus),
    enrollmentStatus: (
      session: Parameters<typeof account.enrollment.status>[0],
    ) => reply(account.enrollment.status(session), EnrollmentStatus),
    alarm: () => account.credentialAlarm,
  };
});

// oxlint-disable-next-line effecttsgo/lazy-effect -- Alchemy RPC serialization requires callable status and alarm methods.
export class AccountRpc extends Context.Service<
  AccountRpc,
  Effect.Success<ReturnType<typeof makeAccountRpc>>
>()("@arctools/AccountRpc") {}

export const accountRpcLayer = (
  config: Parameters<typeof makeAccountRpc>[0],
  provider: typeof TwitchProvider.Service,
) => Layer.effect(AccountRpc, makeAccountRpc(config, provider));
