import { Schema, Array as Arr } from "effect";

import { commandCatalog, twitchOnlyCommands } from "./catalog.js";

/** Every command that can run, on either platform. */
export const CommandName = Schema.Literals([
  ...Arr.map(commandCatalog, (command) => command.name),
  ...twitchOnlyCommands,
]);

export const CommandExecution = Schema.Struct({
  command: CommandName,
  input: Schema.String.check(Schema.isMaxLength(256)),
  deadline: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

export type CommandExecution = typeof CommandExecution.Type;
