import { expect, it } from "@effect/vitest";
import { Array as Arr, Effect, HashSet, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { Story } from "effect/ui/testing";

import { ComposeReply, CopyCommand, FollowChat, HoldCopied } from "./commands";
import { LandingNoDeps } from "./Landing";
import { LandingMessage, initialModel } from "./message";

const landing = Story.make(LandingNoDeps, {});

const moving = { ...initialModel(), reducedMotion: Option.some(false) };

it.effect("trying a command keeps history and answers You", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    const initial = s.model;

    s.send(LandingMessage.ClickedTryCommand({ text: "!find sensors" }));
    expect(s.model.lines.slice(0, 6)).toEqual(initial.lines);
    expect(Option.getOrThrow(Arr.last(s.model.lines))).toMatchObject({
      author: "You",
      text: "!find sensors",
    });

    const answer =
      "Sensors can be found in Security, Technological areas and can be dropped by Snitch, ARC Surveyor.";

    s.expectExact(FollowChat, ComposeReply.make({ text: answer }))
      .resolve(FollowChat, Component.noop)
      .resolve(ComposeReply, answer)
      .resolve(FollowChat, Component.noop);
    expect(Option.getOrThrow(Arr.last(s.model.lines))).toMatchObject({
      author: "ARCToolsBot",
      text: `@You ${answer}`,
    });
  }),
);

it.effect("blank messages are not sent", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.send(LandingMessage.UpdatedChatInput({ value: "   " }))
      .send(LandingMessage.SubmittedChat())
      .expectNone();
    expect(s.model.lines).toEqual(initialModel().lines);
  }),
);

it.effect("rotation is bounded and keeps line keys unique", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    s.given(moving);

    for (let tick = 0; tick < 100; tick++)
      s.send(LandingMessage.TickedChat()).resolve(FollowChat, Component.noop);

    expect(s.model.lines).toHaveLength(32);
    expect(
      HashSet.size(
        HashSet.fromIterable(Arr.map(s.model.lines, (line) => line.id)),
      ),
    ).toBe(32);
    expect(
      Arr.some(s.model.lines, (line) => line.author === "ARCToolsBot"),
    ).toBe(true);
  }),
);

it.effect("rotation waits for the motion preference", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    expect(s.subscriptions).not.toContain("RotateChat");
    s.send(LandingMessage.ChangedReducedMotion({ reduced: true }));
    expect(s.subscriptions).not.toContain("RotateChat");
    s.send(LandingMessage.ChangedReducedMotion({ reduced: false }));
    expect(s.subscriptions).toContain("RotateChat");
  }),
);

it.effect("typing holds the chat still, even for a tick in flight", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    s.given(moving);

    s.send(LandingMessage.FocusedChatInput());
    expect(s.subscriptions).not.toContain("RotateChat");
    s.send(LandingMessage.TickedChat()).expectNone();
    expect(s.model.lines).toEqual(moving.lines);
    s.send(LandingMessage.BlurredChatInput());
    expect(s.subscriptions).toContain("RotateChat");
  }),
);

it.effect("sending a message pauses rotation for two ticks", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    s.given(moving)
      .send(LandingMessage.ClickedTryCommand({ text: "hello" }))
      .resolve(FollowChat, Component.noop);
    s.resolve(ComposeReply, "answer").resolve(FollowChat, Component.noop);
    const { length } = s.model.lines;

    s.send(LandingMessage.TickedChat()).send(LandingMessage.TickedChat());
    s.expectNone();
    expect(s.model.lines).toHaveLength(length);
    s.send(LandingMessage.TickedChat()).resolve(FollowChat, Component.noop);
    expect(s.model.lines).toHaveLength(length + 1);
  }),
);

it.effect("each copy restarts the timer of the Copied label", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    const copy = (text: string) =>
      s
        .send(LandingMessage.ClickedCopyCommand({ text }))
        .resolve(CopyCommand, true);

    copy("!find sensors").expectExact(HoldCopied);
    // The newer copy replaces the pending timer instead of adding one.
    copy("!active").expectExact(HoldCopied);
    expect(s.model.copied).toEqual(Option.some("!active"));
    s.resolve(HoldCopied, undefined).expectNone();
    expect(s.model.copied).toEqual(Option.none());
  }),
);

it.effect("a failed copy says so", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.send(LandingMessage.ClickedCopyCommand({ text: "!active" }))
      .resolve(CopyCommand, false)
      .expectNone();
    expect(s.model.copied).toEqual(Option.none());
    expect(s.model.announcement).toContain("Couldn’t access the clipboard");
  }),
);

it.effect("the keyboard moves focus with the category, without animation", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.send(LandingMessage.PressedCategoryKey({ category: "Events" }))
      .expectExact(HtmlCommand.Focus)
      .resolve(HtmlCommand.Focus, { found: true });
    expect(s.model).toMatchObject({
      category: "Events",
      animateCategory: false,
    });
    s.send(LandingMessage.ClickedCategory({ category: "All" })).expectNone();
    expect(s.model).toMatchObject({ category: "All", animateCategory: true });
  }),
);
