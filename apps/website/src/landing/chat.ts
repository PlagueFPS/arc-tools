import type { CommandName } from "@arctools/commands/catalog";
import { Array as Arr, Option, Schema } from "effect";

import { Command, type Platform, invocationStart, stops } from "./domain";
import { samples } from "./samples";

/** One command in the example chat, and whether the bot has replied yet. */
export const Exchange = Schema.Struct({
  id: Schema.Int,
  author: Schema.String,
  command: Command,
  answered: Schema.Boolean,
});

export type Exchange = typeof Exchange.Type;

/** Older messages scroll away for good. */
const keptExchanges = 12;

const viewers = ["raider_elle", "scrappy", "luna_loots", "moss"] as const;

/** Whoever in the example chat asks for the command at this stop. */
export const viewerAt = (index: number) =>
  Option.getOrElse(Arr.get(viewers, index % viewers.length), () => viewers[0]);

export const commandText = (name: CommandName, platform: Platform) =>
  `${invocationStart(name, platform)}${samples[name].subject}`;

/**
 * Adds a command to the chat. One the bot has not answered yet makes way for
 * it, so spinning past a stop leaves nothing behind.
 */
export const posted = (
  exchanges: ReadonlyArray<Exchange>,
  exchange: Omit<Exchange, "answered">,
): ReadonlyArray<Exchange> =>
  Arr.takeRight(
    Arr.append(
      Arr.filter(exchanges, ({ answered }) => answered),
      { ...exchange, answered: false },
    ),
    keptExchanges,
  );

/** The stop after this one. None once every command has been shown. */
export const stopAfter = (index: number) => Arr.get(stops, index + 1);

/** How long the newest answer stays before the next command, in milliseconds. */
export const readingTime = (name: CommandName) =>
  2_000 + samples[name].answer.length * 25;
