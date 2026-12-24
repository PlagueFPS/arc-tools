import { ArcData } from "@arctools/arc-data";
import { Suggestions } from "@arctools/arc-data/autocomplete";
import type { BotOperations } from "@arctools/bot-contracts";
import { ChatLookup, ChatQuestion } from "@arctools/bot-contracts/chat";
import { executeCommand } from "@arctools/commands";
import {
  AccountError,
  EnrollmentBegin,
  EnrollmentCompletion,
  EnrollmentSession,
  OAuthCompletion,
  type TwitchAccount,
  type TwitchEnrollment,
} from "@arctools/twitch/server";
import { digest } from "@arctools/utils/http";
import {
  Array as Arr,
  Cause,
  Clock,
  Effect,
  Redacted,
  Schema,
  Struct,
} from "effect";

import { friendlyFailure } from "./presentation.js";

/** How long the website's chat waits for a command. */
const chatMs = 4_000;

const OperatorCompletion = OAuthCompletion.mapFields(Struct.omit(["operator"]));

export const botOperations = <R>(clients: {
  readonly account: Effect.Effect<typeof TwitchAccount.Service, never, R>;
  readonly enrollment: Effect.Effect<typeof TwitchEnrollment.Service, never, R>;
  readonly data: Effect.Effect<typeof ArcData.Service, never, R>;
  readonly suggestions: Effect.Effect<typeof Suggestions.Service, never, R>;
  readonly operatorSecret: Redacted.Redacted<string>;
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

    return yield* (yield* clients.account).completeOAuth({
      ...valid,
      operator: yield* digest(Redacted.value(clients.operatorSecret)),
    });
  }),
  answerChat: Effect.fnUntraced(function* (
    question: Parameters<BotOperations["answerChat"]>[0],
  ) {
    const { command, input } = yield* Schema.decodeEffect(ChatQuestion)(
      question,
    ).pipe(Effect.orDie);

    const data = yield* clients.data;
    const deadline = (yield* Clock.currentTimeMillis) + chatMs;

    return yield* executeCommand({ command, input, deadline }).pipe(
      Effect.provideService(ArcData, data),
      Effect.map(({ text }) => ({ text })),
      Effect.catch((error) => Effect.succeed({ text: error.message })),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause),
        () =>
          Effect.logError("Website chat command failed").pipe(
            Effect.annotateLogs({ command }),
            Effect.as({ text: friendlyFailure }),
          ),
      ),
    );
  }),
  suggestNames: Effect.fnUntraced(function* (
    lookup: Parameters<BotOperations["suggestNames"]>[0],
  ) {
    const { kind, query } = yield* Schema.decodeEffect(ChatLookup)(lookup).pipe(
      Effect.orDie,
    );

    const found = yield* (yield* clients.suggestions).suggest(kind, query);

    return Arr.map(Arr.take(found, 8), ({ name }) => name);
  }),
});
