import { Context, Effect } from "effect";

/** Where the website lists every command. */
export class CommandsPage extends Context.Service<
  CommandsPage,
  { readonly url: string }
>()("@arctools/CommandsPage") {}

export const commandsHandler = Effect.fn("Command.commandsHandler")(function* (
  _input: string,
) {
  const { url } = yield* CommandsPage;

  return `See every command at ${url}`;
});
