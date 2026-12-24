import { layer } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import {
  AskBot,
  CopyCommand,
  FindNames,
  HoldCopied,
  RestDial,
} from "./commands";
import { LandingNoDeps } from "./Landing";

const { role } = HtmlLocator;

const landing = HtmlPlay.make(LandingNoDeps, {});

const Commands = Layer.mergeAll(
  RestDial.toLayer(() => Effect.void),
  AskBot.toLayer(({ command, input }) =>
    Effect.succeedSome(`The answer about ${command} ${input}`),
  ),
  FindNames.toLayer(() => Effect.succeed(["Battery"])),
  CopyCommand.toLayer(() => Effect.succeed(true)),
  HoldCopied.toLayer(() => Effect.never),
).pipe(Layer.provideMerge(TestHost.layer()));

const dial = role("radiogroup", { name: "Commands to try" });

const stop = (name: string) => Locator.inside(dial, role("radio", { name }));

const chat = role("log", { name: "Chat with the bot" });

const composer = role("combobox", { name: "Message the bot" });

const platform = (name: string) =>
  Locator.inside(
    role("group", { name: "Chat platform" }),
    role("button", { name }),
  );

layer(Commands, { buildPerTest: true })("landing", (it) => {
  it.effect("the hero links to Twitch enrollment and the Discord install", () =>
    Effect.gen(function* () {
      const page = yield* landing;

      yield* page
        .expect(
          Locator.and(
            role("link", { name: "Add to Discord" }),
            Locator.attr("href", import.meta.env.VITE_DISCORD_INSTALL_URL),
          ),
        )
        .toHaveCount(1);
      // Without rel="external" the client router would take these links.
      yield* page
        .expect(
          Locator.and(
            role("link", { name: "Add to Twitch" }),
            Locator.attr("href", "/oauth/twitch/enroll"),
            Locator.attr("rel", "external"),
          ),
        )
        .toHaveCount(2);
    }),
  );

  it.effect("a stop on the dial asks the bot", () =>
    Effect.gen(function* () {
      const page = yield* landing;

      yield* page
        .expect(chat)
        .toHaveText(/!find sensors.*The answer about find sensors/s);
      yield* page.click(stop("sell"));
      yield* page.expect(stop("sell")).toHaveAttribute("aria-checked", "true");
      yield* page
        .expect(chat)
        .toHaveText(/!sell sensors.*The answer about sell sensors/s);
    }),
  );

  it.effect(
    "a visitor picks a command, then its item, and gets an answer",
    () =>
      Effect.gen(function* () {
        const page = yield* landing;

        yield* page.type(composer, "!cr");
        yield* page.click(role("option", { name: "!craft" }));
        yield* page.type(composer, "!craft bat");
        yield* page.click(role("option", { name: "!craft Battery" }));
        yield* page.expect(chat).toHaveText(/The answer about craft Battery/);
        yield* page.expect(composer).toHaveValue("");
      }),
  );

  it.effect("the reference sends its command to the chat", () =>
    Effect.gen(function* () {
      const page = yield* landing;

      yield* page.click(role("link", { name: "Try loot in the chat" }));
      yield* page.expect(chat).toHaveText(/The answer about loot bastion/);
    }),
  );

  it.effect("one platform choice changes the syntax everywhere", () =>
    Effect.gen(function* () {
      const page = yield* landing;

      yield* page
        .expect(role("button", { name: "Copy !find sensors" }))
        .toHaveCount(1);
      yield* page.click(
        Locator.inside(
          role("region", { name: /Ten commands/ }),
          platform("Discord"),
        ),
      );
      yield* page
        .expect(role("button", { name: "Copy /find item:sensors" }))
        .toHaveCount(1);
      yield* page
        .expect(role("tab", { name: "Discord" }))
        .toHaveAttribute("aria-selected", "true");
    }),
  );

  it.effect("copying a command says so", () =>
    Effect.gen(function* () {
      const page = yield* landing;

      yield* page.click(role("button", { name: "Copy !active" }));
      yield* page
        .expect(Locator.text("Command copied to clipboard."))
        .toHaveAttribute("aria-live", "polite");
    }),
  );

  it.effect("a question opens its answer", () =>
    Effect.gen(function* () {
      const page = yield* landing;
      const question = role("button", { name: "How do I remove it?" });

      yield* page.expect(question).toHaveAttribute("aria-expanded", "false");
      yield* page.click(question);
      yield* page.expect(question).toHaveAttribute("aria-expanded", "true");
    }),
  );
});
