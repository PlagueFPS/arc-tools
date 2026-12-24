import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Exchange } from "./chat";
import { Command, Platform } from "./domain";

export const LandingMessage = UiSchema.TaggedEnum({
  SelectedCommand: { command: Command },
  TurnedDial: { index: Schema.Int },
  /** The dial has been still for a moment. */
  RestedDial: { id: Schema.Int },
  TypedDraft: { draft: Schema.String },
  PickedCompletion: { text: Schema.String },
  RequestedCompletions: { open: Schema.Boolean },
  SubmittedDraft: {},
  FoundNames: { names: Schema.Array(Schema.String) },
  GotAnswer: { id: Schema.Int, text: Schema.Option(Schema.String) },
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
  draft: Schema.String,
  completing: Schema.Boolean,
  /** Names from the game that match the draft. */
  names: Schema.Array(Schema.String),
  openQuestions: Schema.Array(Schema.String),
  copied: Schema.Option(Schema.String),
  announcement: Schema.String,
});

export type LandingModel = typeof LandingModel.Type;

export const initialModel = (): LandingModel => ({
  command: "find",
  platform: "twitch",
  exchanges: [],
  nextId: 0,
  draft: "",
  completing: false,
  names: [],
  openQuestions: [],
  copied: Option.none(),
  announcement: "",
});
