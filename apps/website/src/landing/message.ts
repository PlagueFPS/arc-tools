import { Array as Arr, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Category, ChatLine, chatLoop } from "./domain";

export const LandingMessage = UiSchema.TaggedEnum({
  ClickedCategory: { category: Category },
  PressedCategoryKey: { category: Category },
  UpdatedChatInput: { value: Schema.String },
  FocusedChatInput: {},
  BlurredChatInput: {},
  SubmittedChat: {},
  ClickedTryCommand: { text: Schema.String },
  ChangedReducedMotion: { reduced: Schema.Boolean },
  TickedChat: {},
  ReceivedReply: { text: Schema.String },
  ClickedCopyCommand: { text: Schema.String },
  CompletedCopy: { text: Schema.String, copied: Schema.Boolean },
  ExpiredCopied: {},
});

export type LandingMessage = typeof LandingMessage.Type;

export const LandingModel = Schema.Struct({
  category: Category,
  animateCategory: Schema.Boolean,
  lines: Schema.Array(ChatLine),
  nextId: Schema.Int,
  nextAmbient: Schema.Int,
  input: Schema.String,
  typing: Schema.Boolean,
  reducedMotion: Schema.Option(Schema.Boolean),
  quietTicks: Schema.Int,
  copied: Schema.Option(Schema.String),
  announcement: Schema.String,
});

export type LandingModel = typeof LandingModel.Type;

export const initialModel = (): LandingModel => ({
  category: "All",
  animateCategory: false,
  lines: Arr.map(Arr.take(chatLoop, 6), (line, id) => ({ ...line, id })),
  nextId: 6,
  nextAmbient: 6,
  input: "",
  typing: false,
  reducedMotion: Option.none(),
  quietTicks: 0,
  copied: Option.none(),
  announcement: "",
});
