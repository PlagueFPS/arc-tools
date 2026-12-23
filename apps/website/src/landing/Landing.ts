import { Array as Arr, Option, Stream, String as Str } from "effect";
import { Command, Component, Subscription, UiStruct } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import {
  ComposeReply,
  CopyCommand,
  FollowChat,
  HoldCopied,
  LandingCommands,
} from "./commands";
import { type ChatLine, chatLoop, replyFor } from "./domain";
import {
  LandingMessage,
  LandingModel,
  type LandingModel as Model,
  initialModel,
} from "./message";
import { chatTicks } from "./rotation";
import { categoryRefs, view } from "./view";

/** Bounds the feed, since the sample chat runs for as long as the page is open. */
const maxLines = 32;

const append = (model: Model, line: Omit<ChatLine, "id">): Model =>
  UiStruct.evolve(model, {
    lines: Arr.takeRight(
      Arr.append(model.lines, { ...line, id: model.nextId }),
      maxLines,
    ),
    nextId: model.nextId + 1,
  });

const answerTo = (text: string) =>
  Option.match(replyFor(text), {
    onSome: (sample) => sample.answer,
    onNone: () =>
      "Try !find sensors, !recycle sensors or !event harvester in this preview.",
  });

const composeReply = (text: string) =>
  ComposeReply.make({ text: answerTo(text) }).pipe(
    Command.map((reply) => LandingMessage.ReceivedReply({ text: reply })),
  );

/** The sample chat waits for the motion preference and while someone types. */
const isRotating = (model: Model) =>
  !model.typing && Option.contains(model.reducedMotion, false);

export const LandingNoDeps = Html.component({
  name: "Landing",
  model: LandingModel,
  message: LandingMessage,
}).make({
  init: () => initialModel(),
  update: ($, message) => {
    const send = (input: string) => {
      const text = Str.trim(input);

      return Str.isNonEmpty(text)
        ? $.set(
            UiStruct.evolve(append($.model, { author: "You", text }), {
              input: "",
              quietTicks: 2,
            }),
          )
            .run(FollowChat.make())
            .run(composeReply(text))
        : $.set($.model);
    };

    return LandingMessage.match(message, {
      ClickedCategory: ({ category }) =>
        $.evolve({ category, animateCategory: true }),
      PressedCategoryKey: ({ category }) =>
        $.evolve({ category, animateCategory: false }).run(
          HtmlCommand.Focus.make({ ref: categoryRefs[category] }).pipe(
            Command.asNoop,
          ),
        ),
      UpdatedChatInput: ({ value }) => $.evolve({ input: value }),
      FocusedChatInput: () => $.evolve({ typing: true }),
      BlurredChatInput: () => $.evolve({ typing: false }),
      SubmittedChat: () => send($.model.input),
      ClickedTryCommand: ({ text }) => send(text),
      ChangedReducedMotion: ({ reduced }) =>
        $.evolve({ reducedMotion: Option.some(reduced) }),
      TickedChat: () => {
        if (!isRotating($.model)) return $.set($.model);

        if ($.model.quietTicks > 0)
          return $.evolve({ quietTicks: (ticks) => ticks - 1 });

        return Option.match(Arr.get(chatLoop, $.model.nextAmbient), {
          onNone: () => $.set($.model),
          onSome: (line) =>
            $.set(
              UiStruct.evolve(append($.model, line), {
                nextAmbient: (index) => (index + 1) % chatLoop.length,
              }),
            ).run(FollowChat.make()),
        });
      },
      ReceivedReply: ({ text }) =>
        $.set(
          UiStruct.evolve(
            append($.model, { author: "ARCToolsBot", text: `@You ${text}` }),
            { announcement: `ARCToolsBot: ${text}` },
          ),
        ).run(FollowChat.make()),
      ClickedCopyCommand: ({ text }) =>
        $.run(
          CopyCommand.make({ text }).pipe(
            Command.map((copied) =>
              LandingMessage.CompletedCopy({ text, copied }),
            ),
          ),
        ),
      CompletedCopy: ({ text, copied }) =>
        copied
          ? $.evolve({
              copied: Option.some(text),
              announcement: "Command copied to clipboard.",
            }).run(
              HoldCopied.make().pipe(
                Command.map(() => LandingMessage.ExpiredCopied()),
              ),
            )
          : $.evolve({
              announcement: "Couldn’t access the clipboard. Try copying again.",
            }),
      ExpiredCopied: () => $.evolve({ copied: Option.none() }),
    });
  },
  subscriptions: ({ model }) => [
    HtmlSubscription.onMediaQuery(
      "(prefers-reduced-motion: reduce)",
      (reduced) => LandingMessage.ChangedReducedMotion({ reduced }),
    ),
    isRotating(model) &&
      Subscription.make(
        "RotateChat",
        chatTicks.pipe(Stream.map(() => LandingMessage.TickedChat())),
      ),
  ],
  view,
});

export const Landing = LandingNoDeps.pipe(Component.provide(LandingCommands));
