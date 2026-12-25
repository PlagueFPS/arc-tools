import type { BotOperations } from "@arctools/bot-contracts";
import { OwnerCode, OwnerNonce, OwnerSession } from "@arctools/twitch/owner";
import {
  AccountError,
  EnrollmentBegin,
  EnrollmentCompletion,
  EnrollmentSession,
  OAuthCompletion,
  type TwitchAccount,
  type TwitchEnrollment,
} from "@arctools/twitch/server";
import { Effect, Option, Schema, Struct } from "effect";

const OperatorCompletion = OAuthCompletion.mapFields(Struct.omit(["operator"]));

import type { TwitchOwner } from "./owner.js";

const ownerInput = <A>(schema: Schema.Codec<A>, input: A) =>
  Schema.decodeEffect(schema)(input).pipe(
    Effect.mapError(() => new AccountError({ code: "input" })),
  );

export const botOperations = <R>(clients: {
  readonly account: Effect.Effect<typeof TwitchAccount.Service, never, R>;
  readonly enrollment: Effect.Effect<typeof TwitchEnrollment.Service, never, R>;
  readonly owner: Effect.Effect<typeof TwitchOwner.Service, never, R>;
  /** The owner whose repair requested the authorizations being completed. */
  readonly ownerId: Option.Option<string>;
}) => ({
  enrollmentBegin: Effect.fnUntraced(function* (
    input: Parameters<BotOperations["enrollmentBegin"]>[0],
  ) {
    const valid = yield* Schema.decodeEffect(EnrollmentBegin)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    return yield* (yield* clients.enrollment).begin(valid);
  }),
  enrollmentComplete: Effect.fnUntraced(function* (
    input: Parameters<BotOperations["enrollmentComplete"]>[0],
  ) {
    const valid = yield* Schema.decodeEffect(EnrollmentCompletion)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    return yield* (yield* clients.enrollment).complete(valid);
  }),
  enrollmentLeave: Effect.fnUntraced(function* (
    input: Parameters<BotOperations["enrollmentLeave"]>[0],
  ) {
    const valid = yield* Schema.decodeEffect(EnrollmentSession)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    return yield* (yield* clients.enrollment).leave(valid);
  }),
  enrollmentStatus: Effect.fnUntraced(function* (
    input: Parameters<BotOperations["enrollmentStatus"]>[0],
  ) {
    const valid = yield* Schema.decodeEffect(EnrollmentSession)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    return yield* (yield* clients.enrollment).status(valid);
  }),
  completeOperatorOAuth: Effect.fnUntraced(function* (
    input: Parameters<BotOperations["completeOperatorOAuth"]>[0],
  ) {
    const valid = yield* Schema.decodeEffect(OperatorCompletion)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    const operator = yield* Effect.fromOption(
      clients.ownerId,
      () => new AccountError({ code: "state" }),
    );

    return yield* (yield* clients.account).completeOAuth({
      ...valid,
      operator,
    });
  }),
  ownerBegin: Effect.fnUntraced(function* (state: string) {
    const valid = yield* ownerInput(OwnerNonce, state);

    return (yield* clients.owner).authorizeUrl(valid);
  }),
  ownerSignIn: Effect.fnUntraced(function* (code: string) {
    const valid = yield* ownerInput(OwnerCode, code);

    return yield* (yield* clients.owner).signIn(valid);
  }),
  ownerStatus: Effect.fnUntraced(function* (session: string) {
    const valid = yield* ownerInput(OwnerSession, session);

    return yield* (yield* clients.owner).status(valid);
  }),
  ownerRepair: Effect.fnUntraced(function* (session: string) {
    const valid = yield* ownerInput(OwnerSession, session);

    return yield* (yield* clients.owner).repair(valid);
  }),
});
