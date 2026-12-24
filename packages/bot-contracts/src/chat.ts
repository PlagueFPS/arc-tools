import { SuggestionKind } from "@arctools/arc-data/autocomplete";
import { CommandName } from "@arctools/commands/schemas";
import { Schema } from "effect";

/** A command someone tries in the website's chat. */
export const ChatQuestion = Schema.Struct({
  command: CommandName,
  input: Schema.String.check(Schema.isMaxLength(100)),
});

export type ChatQuestion = typeof ChatQuestion.Type;

/** What the bot replies, including when it has nothing or could not finish. */
export const ChatAnswer = Schema.Struct({ text: Schema.String });

export type ChatAnswer = typeof ChatAnswer.Type;

export const ChatLookup = Schema.Struct({
  kind: SuggestionKind,
  query: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
});

export type ChatLookup = typeof ChatLookup.Type;

/** Names that finish a command, best match first. */
export const ChatNames = Schema.Array(Schema.String);
