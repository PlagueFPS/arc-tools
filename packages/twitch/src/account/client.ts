import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Schema } from "effect";

import {
  AccountError,
  SubscriptionAdmission,
  AccountStatus,
  DispatchOutcome,
  SetupResult,
  EnrollmentStatus,
  TwitchEnrollment,
  TwitchAccount,
} from "../contracts.js";
import type { AccountRpc } from "./rpc.js";

type AccountStub<E> = {
  readonly [K in keyof typeof TwitchAccount.Service]: (
    ...args: Parameters<(typeof AccountRpc.Service)[K]>
  ) => Effect.Effect<unknown, E, RuntimeContext>;
};

const makeReplyDecoder = Effect.fnUntraced(function* () {
  const runtime = yield* RuntimeContext;

  const decode = Effect.fnUntraced(function* <A, I, E>(
    effect: Effect.Effect<unknown, E, RuntimeContext>,
    schema: Schema.Codec<A, I>,
  ) {
    const raw = yield* effect.pipe(
      Effect.provideService(RuntimeContext, runtime),
      Effect.mapError(() => new AccountError({ code: "provider" })),
    );

    const response = yield* Schema.decodeUnknownEffect(
      Schema.Union([
        Schema.Struct({ kind: Schema.Literal("success"), value: schema }),
        Schema.Struct({
          kind: Schema.Literal("failure"),
          code: AccountError.fields.code,
        }),
      ]),
    )(raw).pipe(Effect.mapError(() => new AccountError({ code: "provider" })));

    if (response.kind === "failure")
      return yield* new AccountError({ code: response.code });

    return response.value;
  });

  return decode;
});

/** Calls the account object as if it were a local `TwitchAccount`. */
export const makeAccountClient = Effect.fnUntraced(function* <E>(
  object: AccountStub<E>,
) {
  const decode = yield* makeReplyDecoder();

  return TwitchAccount.of({
    dispatch: (input) => decode(object.dispatch(input), DispatchOutcome),
    setup: (operator) => decode(object.setup(operator), SetupResult),
    status: decode(object.status(), AccountStatus),
    completeOAuth: (input) =>
      decode(object.completeOAuth(input), AccountStatus),
    observeSubscription: (input) =>
      decode(object.observeSubscription(input), SubscriptionAdmission),
  });
});

type EnrollmentStub<E> = {
  readonly [
    K in
      | "beginEnrollment"
      | "completeEnrollment"
      | "enrollmentStatus"
      | "leaveEnrollment"
  ]: (
    ...args: Parameters<(typeof AccountRpc.Service)[K]>
  ) => Effect.Effect<unknown, E, RuntimeContext>;
};

/** Calls the account object as if it were a local `TwitchEnrollment`. */
export const makeEnrollmentClient = Effect.fnUntraced(function* <E>(
  object: EnrollmentStub<E>,
) {
  const decode = yield* makeReplyDecoder();

  return TwitchEnrollment.of({
    leave: (session) =>
      decode(object.leaveEnrollment(session), EnrollmentStatus),
    begin: (input) => decode(object.beginEnrollment(input), Schema.String),
    complete: (input) =>
      decode(object.completeEnrollment(input), EnrollmentStatus),
    status: (session) =>
      decode(object.enrollmentStatus(session), EnrollmentStatus),
  });
});
