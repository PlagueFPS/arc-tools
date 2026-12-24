import type { SuggestionKind } from "@arctools/arc-data/autocomplete";
import {
  type CommandName,
  type SlashOption,
  commandCatalog,
} from "@arctools/commands/catalog";
import { Array as Arr, Option, Schema, String as Str } from "effect";
import { UiSchema } from "effect/ui";

import { type Platform, catalogEntry, invocationStart } from "./domain";

export const Reply = UiSchema.TaggedEnum({
  Asking: {},
  Answered: { text: Schema.String },
  /** Said by the page, because the bot would not answer this. */
  Note: { text: Schema.String },
  Unavailable: {},
});

export type Reply = typeof Reply.Type;

/** One message in the chat and what came of it. */
export const Exchange = Schema.Struct({
  id: Schema.Int,
  text: Schema.String,
  /** The dial replaces its own last message instead of filling the chat. */
  from: Schema.Literals(["dial", "visitor"]),
  reply: Reply,
});

export type Exchange = typeof Exchange.Type;

/** Older messages scroll away for good. */
export const shownExchanges = 20;

/** What the dial and the reference ask, chosen to have something to show. */
const demoSubjects = {
  find: "sensors",
  loot: "bastion",
  sell: "sensors",
  buy: "sensors",
  craft: "bandage",
  recycle: "sensors",
  recycleto: "battery",
  event: "harvester",
  active: "",
  upcoming: "",
} satisfies Record<CommandName, string>;

export const commandText = (
  name: CommandName,
  subject: string,
  platform: Platform,
) => `${invocationStart(name, platform)}${subject}`;

export const demoText = (name: CommandName, platform: Platform) =>
  commandText(name, demoSubjects[name], platform);

const takesSubject = (name: CommandName) =>
  catalogEntry(name).slashOptions.length > 0;

/** Reads `!find sensors` and `/find item:sensors` alike. */
const parse = (text: string) =>
  Option.map(
    Option.fromNullishOr(
      /^[!/](\w+)(?:\s+(?:[a-z_]+:)?(.*))?$/i.exec(Str.trim(text)),
    ),
    ([, name = "", subject = ""]) => ({
      name: Str.toLowerCase(name),
      subject: Str.trim(subject),
    }),
  );

const commandNamed = (typed: string) =>
  Option.map(
    Arr.findFirst(commandCatalog, ({ name }) => name === typed),
    ({ name }): CommandName => name,
  );

export interface Question {
  readonly command: CommandName;
  readonly input: string;
}

export const commandIn = (text: string) =>
  Option.flatMap(parse(text), ({ name }) => commandNamed(name));

/** What to ask the bot, or none when it would stay quiet or need more. */
export const questionIn = (text: string): Option.Option<Question> =>
  Option.flatMap(parse(text), ({ name, subject }) =>
    Option.filter(
      Option.map(commandNamed(name), (command) => ({
        command,
        input: takesSubject(command) ? subject : "",
      })),
      ({ command, input }) => !takesSubject(command) || input !== "",
    ),
  );

/** Why the bot was not asked. */
export const noteFor = (text: string, platform: Platform) =>
  Option.match(commandIn(text), {
    onNone: () =>
      `The bot only answers commands. Try ${demoText("find", platform)}.`,
    onSome: (name) =>
      `Say what to look up: ${catalogEntry(name).usage[platform]}`,
  });

/** The same command as the other platform types it. Other text stays. */
export const rewritten = (text: string, platform: Platform) =>
  Option.match(questionIn(text), {
    onNone: () => text,
    onSome: ({ command, input }) => commandText(command, input, platform),
  });

export interface Lookup {
  readonly kind: SuggestionKind;
  readonly query: string;
}

/** The name a half-typed command still needs, if someone started one. */
export const lookupIn = (draft: string): Option.Option<Lookup> =>
  Option.flatMap(questionIn(draft), ({ command, input }) =>
    Option.map(
      Option.flatMapNullishOr(
        Arr.head<SlashOption>(catalogEntry(command).slashOptions),
        ({ autocomplete }) => autocomplete,
      ),
      (kind) => ({ kind, query: input }),
    ),
  );

/**
 * Ways to finish the draft: a command while its name is typed, then names from
 * the game. `names` may answer an older draft, so it is filtered again.
 */
export const completions = (options: {
  readonly draft: string;
  readonly names: ReadonlyArray<string>;
  readonly platform: Platform;
}): ReadonlyArray<string> => {
  const { draft, names, platform } = options;
  const typed = Option.fromNullishOr(/^(?:[!/](\w*))?$/.exec(draft));

  if (Option.isSome(typed)) {
    const start = Str.toLowerCase(typed.value[1] ?? "");

    return Arr.map(
      Arr.filter(commandCatalog, ({ name }) => Str.startsWith(start)(name)),
      ({ name }) => invocationStart(name, platform),
    );
  }

  return Option.match(commandIn(draft), {
    onNone: () => [],
    onSome: (name) =>
      !takesSubject(name)
        ? []
        : Option.match(questionIn(draft), {
            onNone: () => [demoText(name, platform)],
            onSome: ({ input }) =>
              Arr.map(
                Arr.filter(names, (found) =>
                  Str.includes(Str.toLowerCase(input))(Str.toLowerCase(found)),
                ),
                (found) => commandText(name, found, platform),
              ),
          }),
  });
};
