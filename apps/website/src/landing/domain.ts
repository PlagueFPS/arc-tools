import { commandCatalog, type CommandName } from "@arctools/commands/catalog";
import { Array as Arr, Option, Schema } from "effect";

export const Platform = Schema.Literals(["twitch", "discord"]);

export type Platform = typeof Platform.Type;

export const platformName = {
  twitch: "Twitch",
  discord: "Discord",
} satisfies Record<Platform, string>;

export const Command = Schema.Literals(
  Arr.map(commandCatalog, (command) => command.name),
);

/** The commands by the question they answer, in the order every variant shows them. */
export const groups = [
  { title: "Where to find it", commands: ["find", "loot"] },
  { title: "What it’s worth", commands: ["sell", "buy"] },
  {
    title: "What to do with it",
    commands: ["craft", "recycle", "recycleto"],
  },
  { title: "What’s on now", commands: ["event", "active", "upcoming"] },
] as const satisfies ReadonlyArray<{
  readonly title: string;
  readonly commands: ReadonlyArray<CommandName>;
}>;

/** Every command, in the order the groups list them. */
export const stops: ReadonlyArray<CommandName> = Arr.flatMap(
  groups,
  (group): ReadonlyArray<CommandName> => group.commands,
);

export const stopIndex = (name: CommandName) =>
  Option.getOrElse(
    Arr.findFirstIndex(stops, (stop) => stop === name),
    () => 0,
  );

export const catalogEntry = (name: CommandName) =>
  Option.getOrElse(
    Arr.findFirst(commandCatalog, (command) => command.name === name),
    () => commandCatalog[0]!,
  );

/**
 * The parts of a command before its subject: `!find ` in Twitch chat, and
 * `/find item:` in Discord.
 */
export const invocationStart = (name: CommandName, platform: Platform) => {
  const option = Option.map(
    Arr.head<string>(
      Arr.map(catalogEntry(name).slashOptions, (option) => option.name),
    ),
    (option) => (platform === "discord" ? ` ${option}:` : " "),
  );

  return `${platform === "discord" ? "/" : "!"}${name}${Option.getOrElse(option, () => "")}`;
};
