import type { CommandName } from "@arctools/commands/catalog";
import { Array as Arr, Option } from "effect";
import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  type Exchange,
  posted,
  readingTime,
  stopAfter,
  viewerAt,
} from "./chat";
import {
  CopyCommand,
  HoldCopied,
  LandingCommands,
  ReadAnswer,
  TypeReply,
} from "./commands";
import { stopIndex, stops } from "./domain";
import { LandingMessage, LandingModel, initialModel } from "./message";
import { view } from "./view";

/** Puts a command at the top of the dial and in the chat. */
const asked = (
  model: LandingModel,
  command: CommandName,
  author: string,
): LandingModel => ({
  ...model,
  command,
  exchanges: posted(model.exchanges, { id: model.nextId, author, command }),
  nextId: model.nextId + 1,
});

/** A visitor who picks a command takes over, so the chat stops playing. */
const picked = (model: LandingModel, command: CommandName) => ({
  ...asked(model, command, "you"),
  playing: false,
});

const reply = (id: number) =>
  TypeReply.make().pipe(Command.map(() => LandingMessage.Replied({ id })));

const read = (command: CommandName) =>
  ReadAnswer.make({ milliseconds: readingTime(command) }).pipe(
    Command.map((played) => LandingMessage.ReadAnswer({ played })),
  );

export const LandingNoDeps = Html.component({
  name: "Landing",
  model: LandingModel,
  message: LandingMessage,
}).make({
  init: ($) => {
    const model = initialModel();

    return $.set(model).run(read(model.command));
  },
  update: {
    SelectedCommand: ($, { command }) =>
      $.set(picked($.model, command)).run(reply($.model.nextId)),
    TurnedDial: ($, { index }) =>
      Option.match(Arr.get(stops, index), {
        onNone: () => $.model,
        onSome: (command) =>
          command === $.model.command
            ? $.model
            : $.set(picked($.model, command)).run(reply($.model.nextId)),
      }),
    Replied: ($, { id }) => {
      const next = $.evolve({
        exchanges: Arr.map((exchange: Exchange) =>
          exchange.id === id ? { ...exchange, answered: true } : exchange,
        ),
      });

      return $.model.playing ? next.run(read($.model.command)) : next;
    },
    ReadAnswer: ($, { played }) => {
      if (!$.model.playing) return $.model;
      const index = stopIndex($.model.command);

      return Option.match(played ? stopAfter(index) : Option.none(), {
        // Every command has had its turn, or this visitor wants less motion.
        onNone: () => $.evolve({ playing: false }),
        onSome: (command) =>
          $.set(asked($.model, command, viewerAt(index + 1))).run(
            reply($.model.nextId),
          ),
      });
    },
    SelectedPlatform: ($, { platform }) => $.evolve({ platform }),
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
