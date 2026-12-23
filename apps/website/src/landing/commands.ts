import { Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { afterPaint } from "../lib/paint";

class ClipboardUnavailable extends Schema.TaggedError<
  ClipboardUnavailable,
  { readonly brand: unique symbol }
>()("ClipboardUnavailable", {}) {}

/** Pauses before the bot answers, so the preview reads like a conversation. */
export class ComposeReply extends Command.Service<ComposeReply>()(
  "landing/ComposeReply",
  { args: { text: Schema.String }, success: Schema.String },
) {
  static readonly layer = this.toLayer(({ text }) =>
    Effect.succeed(text).pipe(Effect.delay("650 millis")),
  );
}

/** Scrolls the chat feed to the line that was just added. */
export class FollowChat extends Command.Service<FollowChat>()(
  "landing/FollowChat",
  { mode: "switch" },
) {
  static readonly layer = this.toLayer(() =>
    afterPaint.pipe(
      Effect.andThen(
        Effect.sync(() => {
          const feed = document.getElementById("chat-feed");

          if (feed) feed.scrollTop = feed.scrollHeight;
        }),
      ),
    ),
  );
}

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

export const LandingCommands = Layer.mergeAll(
  ComposeReply.layer,
  FollowChat.layer,
  CopyCommand.layer,
  HoldCopied.layer,
);
