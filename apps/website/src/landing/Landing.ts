import type { CommandName } from "@arctools/commands/catalog";
import { Array as Arr, Option, String as Str } from "effect";
import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  type Exchange,
  Reply,
  commandIn,
  demoText,
  lookupIn,
  noteFor,
  questionIn,
  rewritten,
  shownExchanges,
} from "./chat";
import {
  AskBot,
  CopyCommand,
  FindNames,
  HoldCopied,
  LandingCommands,
  RestDial,
} from "./commands";
import { stops } from "./domain";
import { LandingMessage, LandingModel, initialModel } from "./message";
import { view } from "./view";

/** Posts a message. It is `Asking` when the bot would answer it. */
const post = (
  model: LandingModel,
  text: string,
  from: Exchange["from"],
): LandingModel => {
  const kept = Arr.filter(
    model.exchanges,
    (exchange, index) =>
      from === "visitor" ||
      exchange.from === "visitor" ||
      index < model.exchanges.length - 1,
  );

  return {
    ...model,
    command: Option.getOrElse(commandIn(text), () => model.command),
    exchanges: Arr.takeRight(
      Arr.append(kept, {
        id: model.nextId,
        text,
        from,
        reply: Option.match(questionIn(text), {
          onNone: () => Reply.Note({ text: noteFor(text, model.platform) }),
          onSome: () => Reply.Asking(),
        }),
      }),
      shownExchanges,
    ),
    nextId: model.nextId + 1,
  };
};

const ask = (id: number, text: string) =>
  Option.map(questionIn(text), (question) =>
    AskBot.make(question).pipe(
      Command.map((answer) => LandingMessage.GotAnswer({ id, text: answer })),
    ),
  );

const turned = (model: LandingModel, command: CommandName) =>
  post(model, demoText(command, model.platform), "dial");

const rest = (id: number) =>
  RestDial.make().pipe(Command.map(() => LandingMessage.RestedDial({ id })));

const submitted = (model: LandingModel, text: string): LandingModel => ({
  ...post(model, text, "visitor"),
  draft: "",
  completing: false,
  names: [],
});

export const LandingNoDeps = Html.component({
  name: "Landing",
  model: LandingModel,
  message: LandingMessage,
}).make({
  init: ($) => {
    const model = initialModel();

    return $.set(turned(model, model.command)).run(rest(model.nextId));
  },
  update: {
    SelectedCommand: ($, { command }) =>
      $.set(turned($.model, command)).run(rest($.model.nextId)),
    TurnedDial: ($, { index }) =>
      Option.match(Arr.get(stops, index), {
        onNone: () => $.model,
        onSome: (command) =>
          command === $.model.command
            ? $.model
            : $.set(turned($.model, command)).run(rest($.model.nextId)),
      }),
    // A dial that moved on has replaced the message, so nobody asks for it.
    RestedDial: ($, { id }) =>
      Option.match(
        Option.flatMap(
          Arr.findFirst($.model.exchanges, (exchange) => exchange.id === id),
          ({ text }) => ask(id, text),
        ),
        { onNone: () => $.model, onSome: (command) => $.run(command) },
      ),
    TypedDraft: ($, { draft }) =>
      Option.match(lookupIn(draft), {
        onNone: () => $.evolve({ draft, names: [] }),
        onSome: (lookup) =>
          $.evolve({ draft }).run(
            FindNames.make(lookup).pipe(
              Command.map((names) => LandingMessage.FoundNames({ names })),
            ),
          ),
      }),
    PickedCompletion: ($, { text }) =>
      Option.match(ask($.model.nextId, text), {
        // A bare command still needs its item, so offer those next.
        onNone: () => $.evolve({ draft: text, completing: true, names: [] }),
        onSome: (command) => $.set(submitted($.model, text)).run(command),
      }),
    RequestedCompletions: ($, { open }) => $.evolve({ completing: open }),
    SubmittedDraft: ($) => {
      const text = Str.trim($.model.draft);

      if (text === "") return $.model;
      const next = $.set(submitted($.model, text));

      return Option.match(ask($.model.nextId, text), {
        onNone: () => next,
        onSome: (command) => next.run(command),
      });
    },
    FoundNames: ($, { names }) => $.evolve({ names }),
    GotAnswer: ($, { id, text }) =>
      $.evolve({
        exchanges: Arr.map((exchange: Exchange) =>
          exchange.id === id
            ? {
                ...exchange,
                reply: Option.match(text, {
                  onNone: () => Reply.Unavailable(),
                  onSome: (text) => Reply.Answered({ text }),
                }),
              }
            : exchange,
        ),
      }),
    SelectedPlatform: ($, { platform }) =>
      $.evolve({
        platform,
        draft: "",
        completing: false,
        names: [],
        exchanges: Arr.map($.model.exchanges, (exchange) => ({
          ...exchange,
          text: rewritten(exchange.text, platform),
        })),
      }),
    ToggledQuestions: ($, { open }) => $.evolve({ openQuestions: open }),
    ClickedCopyCommand: ($, { text }) =>
      $.run(
        CopyCommand.make({ text }).pipe(
          Command.map((copied) =>
            LandingMessage.CompletedCopy({ text, copied }),
          ),
        ),
      ),
    CompletedCopy: ($, { text, copied }) =>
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
    ExpiredCopied: ($) => $.evolve({ copied: Option.none() }),
  },
  view,
});

export const Landing = LandingNoDeps.pipe(Component.provide(LandingCommands));
