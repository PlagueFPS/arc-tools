import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ComposeReply, CopyCommand, FollowChat, HoldCopied } from "./commands";
import { LandingNoDeps } from "./Landing";

const { role, label } = HtmlLocator;

const landing = HtmlScene.make(LandingNoDeps, {});

const button = (name: string) => role("button", { name });

const pressed = (name: string) =>
  Locator.and(button(name), Locator.attr("aria-pressed", "true"));

it.effect("the hero links to Twitch enrollment and the Discord install", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.expect(role("heading", { level: 1 }))
      .toHaveText("The best ARC Raiders chat bot.")
      // Without rel="external" the client router would take this link.
      .expect(role("link", { name: "Add to Twitch" }))
      .toHaveAttributes({ href: "/oauth/twitch/enroll", rel: "external" })
      .expect(role("link", { name: "Add to Discord" }))
      .toHaveAttribute("href", import.meta.env.VITE_DISCORD_INSTALL_URL);
  }),
);

it.effect("category filters keep both provider examples", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.click(button("Events"))
      .expect(role("heading", { name: "find" }))
      .toBeAbsent()
      .expect(button("Copy twitch example for active"))
      .toExist()
      .expect(button("Copy discord example for active"))
      .toExist()
      .click(button("All"))
      .expect(role("heading", { name: "find" }))
      .toExist();
  }),
);

it.effect("copying an example labels it and announces it", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    const example = button("Copy discord example for find");

    s.click(example)
      .expectExact(CopyCommand.make({ text: "/find item:sensors" }))
      .resolve(CopyCommand, true)
      .expect(example)
      .toHaveText(/Copied$/)
      .expect(Locator.text("Command copied to clipboard."))
      .toHaveAttribute("aria-live", "polite")
      .resolve(HoldCopied, undefined)
      .expect(example)
      .toHaveText(/Copy$/);
  }),
);

it.effect("try buttons and the composer send messages as You", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    const composer = label("Try a chat command");
    const log = role("log");

    s.click(button("!find sensors"))
      .resolve(FollowChat, Component.noop)
      .expect(log)
      .toHaveText(/You: !find sensors$/)
      .resolve(ComposeReply, "Sensors can be found")
      .resolve(FollowChat, Component.noop)
      .expect(log)
      .toHaveText(/@You Sensors can be found$/)
      .type(composer, "!event harvester")
      .submit(composer)
      .resolve(FollowChat, Component.noop)
      .resolve(ComposeReply, "Harvester starts in 18m")
      .resolve(FollowChat, Component.noop)
      .expect(log)
      .toHaveText(/You: !event harvester/)
      .expect(composer)
      .toHaveValue("");
  }),
);

it.effect("arrow keys, Home, End and digits select a category", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    const press = (from: string, key: string, to: string) => {
      s.keydown(button(from), key);
      expect(s.defaultPrevented).toBe(true);
      s.resolve(HtmlCommand.Focus, { found: true })
        .expect(pressed(to))
        .toExist();
    };

    press("All", "ArrowRight", "Items");
    press("Items", "ArrowLeft", "All");
    press("All", "ArrowLeft", "Events");
    press("Events", "ArrowRight", "All");
    press("All", "End", "Events");
    press("Events", "Home", "All");
    press("All", "3", "Workshop");
    press("Items", "Enter", "Items");
    press("All", " ", "All");
  }),
);

it.effect("other keys and browser shortcuts pass through", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    // `expectIgnored` holds only while the event keeps its browser default.
    s.keydown(button("All"), "Tab")
      .expectIgnored()
      .keydown(button("All"), "5")
      .expectIgnored()
      .keydown(button("All"), "ArrowRight", { alt: true })
      .expectIgnored()
      .expect(pressed("All"))
      .toExist();
  }),
);
