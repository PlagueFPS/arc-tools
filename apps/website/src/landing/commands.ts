import {
  ChatAnswer,
  ChatLookup,
  ChatNames,
  ChatQuestion,
} from "@arctools/bot-contracts/chat";
import { Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command } from "effect/ui";

import { chatAnswerPath, chatNamesPath } from "../routes";

class ClipboardUnavailable extends Schema.TaggedError<
  ClipboardUnavailable,
  { readonly brand: unique symbol }
>()("ClipboardUnavailable", {}) {}

const writeClipboard = (text: string) =>
  Effect.tryPromise({
    try: () => navigator.clipboard.writeText(text),
    catch: () => new ClipboardUnavailable(),
  });

/** For browsers and embedded views without the asynchronous clipboard. */
const copySelection = (text: string) =>
  Effect.try({
    try: () => {
      const previous = document.activeElement;
      const input = document.createElement("textarea");
      input.value = text;
      input.readOnly = true;
      input.style.cssText =
        "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
      document.body.appendChild(input);
      input.select();

      try {
        if (!document.execCommand("copy")) throw new ClipboardUnavailable();
      } finally {
        input.remove();

        if (previous instanceof HTMLElement)
          previous.focus({ preventScroll: true });
      }
    },
    catch: () => new ClipboardUnavailable(),
  });

/** Copies a command and reports whether it reached the clipboard. */
export class CopyCommand extends Command.Service<CopyCommand>()(
  "landing/CopyCommand",
  { args: { text: Schema.String }, success: Schema.Boolean },
) {
  static readonly layer = this.toLayer(({ text }) =>
    writeClipboard(text).pipe(
      Effect.catchTag("ClipboardUnavailable", () => copySelection(text)),
      Effect.isSuccess,
    ),
  );
}

/** Times the "Copied" label. A newer copy restarts it. */
export class HoldCopied extends Command.Service<HoldCopied>()(
  "landing/HoldCopied",
  { success: Schema.Void, mode: "switch" },
) {
  static readonly layer = this.toLayer(() => Effect.sleep("2 seconds"));
}

/** Waits for the dial to settle, so spinning past a stop asks nothing. */
export class RestDial extends Command.Service<RestDial>()("landing/RestDial", {
  success: Schema.Void,
}) {
  static readonly layer = this.toLayer(() => Effect.sleep("350 millis"));
}

/** Runs a command on the real bot. None means it could not be reached. */
export class AskBot extends Command.Service<AskBot>()("landing/AskBot", {
  args: ChatQuestion.fields,
  success: Schema.Option(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

      return (question) =>
        client.get(chatAnswerPath, { urlParams: question }).pipe(
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(ChatAnswer)),
          Effect.timeout("8 seconds"),
          Effect.map(({ text }) => text),
          Effect.option,
        );
    }),
  );
}

/** Finds names from the game once typing pauses. A newer draft replaces it. */
export class FindNames extends Command.Service<FindNames>()(
  "landing/FindNames",
  {
    args: ChatLookup.fields,
    success: Schema.Array(Schema.String),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);

      return (lookup) =>
        Effect.sleep("150 millis").pipe(
          Effect.andThen(client.get(chatNamesPath, { urlParams: lookup })),
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(ChatNames)),
          Effect.timeout("4 seconds"),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        );
    }),
  );
}

export const LandingCommands = Layer.mergeAll(
  CopyCommand.layer,
  HoldCopied.layer,
  RestDial.layer,
  AskBot.layer,
  FindNames.layer,
);
