import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Exchange, viewerAt } from "./chat";
import { Command, Platform } from "./domain";

export const LandingMessage = UiSchema.TaggedEnum({
  SelectedCommand: { command: Command },
  TurnedDial: { index: Schema.Int },
  /** The bot has finished typing. */
  Replied: { id: Schema.Int },
  /** The newest answer has been up long enough. */
  ReadAnswer: { played: Schema.Boolean },
  SelectedPlatform: { platform: Platform },
  ToggledQuestions: { open: Schema.Array(Schema.String) },
  ClickedCopyCommand: { text: Schema.String },
  CompletedCopy: { text: Schema.String, copied: Schema.Boolean },
  ExpiredCopied: {},
});

export type LandingMessage = typeof LandingMessage.Type;

export const LandingModel = Schema.Struct({
  /** The command at the top of the dial, which is the last one asked. */
  command: Command,
  /** One choice for the whole page: the chat, the reference and the setup. */
  platform: Platform,
  exchanges: Schema.Array(Exchange),
  nextId: Schema.Int,
  /** The chat goes through the commands by itself until someone picks one. */
  playing: Schema.Boolean,
  openQuestions: Schema.Array(Schema.String),
  copied: Schema.Option(Schema.String),
  announcement: Schema.String,
});

export type LandingModel = typeof LandingModel.Type;

export const initialModel = (): LandingModel => ({
  command: "find",
  platform: "twitch",
  exchanges: [{ id: 0, author: viewerAt(0), command: "find", answered: true }],
  nextId: 1,
  playing: true,
  openQuestions: [],
  copied: Option.none(),
  announcement: "",
});
