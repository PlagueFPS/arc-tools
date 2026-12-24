import { Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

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

/** How long the bot seems to type. A newer command restarts it. */
export class TypeReply extends Command.Service<TypeReply>()(
  "landing/TypeReply",
  { success: Schema.Void, mode: "switch" },
) {
  static readonly layer = this.toLayer(() => Effect.sleep("700 millis"));
}

/** Whether someone can see the chat and is not pointing at it or reading back. */
const isWatchingChat = Effect.sync(() => {
  const demo = document.getElementById("try");
  const log = demo?.querySelector("[role=log]");

  if (document.hidden || !demo || !log) return false;
  const bounds = log.getBoundingClientRect();

  return (
    bounds.bottom > 0 &&
    bounds.top < innerHeight &&
    log.scrollHeight - log.scrollTop - log.clientHeight < 32 &&
    !demo.matches(":has(:focus-visible)") &&
    !log.matches(":hover")
  );
});

/**
 * Leaves time to read an answer, for as long as nobody is watching. False
 * when the visitor asked for less motion, so the chat should not play at all.
 */
export class ReadAnswer extends Command.Service<ReadAnswer>()(
  "landing/ReadAnswer",
  {
    args: { milliseconds: Schema.Int },
    success: Schema.Boolean,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.fnUntraced(function* ({ milliseconds }) {
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
      yield* Effect.sleep(milliseconds);

      while (!(yield* isWatchingChat)) yield* Effect.sleep("1 second");

      return true;
    }),
  );
}

export const LandingCommands = Layer.mergeAll(
  CopyCommand.layer,
  HoldCopied.layer,
  TypeReply.layer,
  ReadAnswer.layer,
);
