import { expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Option } from "effect";
import { Story } from "effect/ui/testing";

import { Reply } from "./chat";
import {
  AskBot,
  CopyCommand,
  FindNames,
  HoldCopied,
  RestDial,
} from "./commands";
import { LandingNoDeps } from "./Landing";
import { LandingMessage, type LandingModel } from "./message";
import { followed, restingStop } from "./turnDial";

const landing = Story.make(LandingNoDeps, {});

const texts = (model: LandingModel) =>
  Arr.map(model.exchanges, ({ text }) => text);

it.effect("the dial asks only for the stop it rests on", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.keepPending(RestDial).send(LandingMessage.TurnedDial({ index: 2 }));
    s.keepPending(RestDial).send(LandingMessage.TurnedDial({ index: 3 }));
    expect(texts(s.model)).toEqual(["!buy sensors"]);

    s.resolve(RestDial, undefined).resolve(RestDial, undefined);
    s.resolve(RestDial, undefined).expectExact(AskBot);
    s.resolve(AskBot, Option.some("Celeste, 10 seeds")).expectNone();
    expect(s.model.exchanges[0]?.reply).toEqual(
      Reply.Answered({ text: "Celeste, 10 seeds" }),
    );

    s.send(LandingMessage.TurnedDial({ index: 99 }));
    expect(s.model.command).toBe("buy");
  }),
);

it.effect("what a visitor sends stays, and turns the dial", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.resolve(RestDial, undefined).resolve(AskBot, Option.some("Security"));
    s.send(LandingMessage.TypedDraft({ draft: "!sell battery" }));
    s.resolve(FindNames, ["Battery"]).send(
      LandingMessage.RequestedCompletions({ open: true }),
    );
    s.send(LandingMessage.SubmittedDraft());
    expect(s.model).toMatchObject({
      command: "sell",
      draft: "",
      completing: false,
    });

    s.resolve(AskBot, Option.some("640 coins"));
    s.send(LandingMessage.SelectedCommand({ command: "active" }));
    s.keepPending(RestDial).send(
      LandingMessage.SelectedCommand({ command: "upcoming" }),
    );
    expect(texts(s.model)).toEqual([
      "!find sensors",
      "!sell battery",
      "!upcoming",
    ]);
    s.resolve(RestDial, undefined).resolve(RestDial, undefined);
    s.resolve(AskBot, Option.none());
  }),
);

it.effect("a message the bot would ignore gets a note", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.resolve(RestDial, undefined).resolve(AskBot, Option.none());
    expect(s.model.exchanges[0]?.reply).toEqual(Reply.Unavailable());

    s.send(LandingMessage.TypedDraft({ draft: "hello" }))
      .send(LandingMessage.SubmittedDraft())
      .expectNone();
    expect(s.model.exchanges[1]?.reply._tag).toBe("Note");
  }),
);

it.effect("picking a command asks for its item before sending", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.resolve(RestDial, undefined).resolve(AskBot, Option.none());
    s.send(LandingMessage.PickedCompletion({ text: "!craft " })).expectNone();
    expect(s.model).toMatchObject({ draft: "!craft ", completing: true });

    s.send(
      LandingMessage.PickedCompletion({ text: "!craft bandage" }),
    ).expectExact(AskBot);
    expect(s.model).toMatchObject({ draft: "", completing: false });
    s.resolve(AskBot, Option.some("1 fabric"));
  }),
);

it.effect("each copy restarts the timer of the Copied label", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    s.resolve(RestDial, undefined).resolve(AskBot, Option.none());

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
    s.resolve(RestDial, undefined).resolve(AskBot, Option.none());

    s.send(LandingMessage.ClickedCopyCommand({ text: "!active" }))
      .resolve(CopyCommand, false)
      .expectNone();
    expect(s.model.copied).toEqual(Option.none());
    expect(s.model.announcement).toContain("Couldn’t access the clipboard");
  }),
);

it.each([
  { turned: 0, speed: 0, stop: 4 },
  { turned: -14, speed: 0, stop: 5 },
  { turned: 30, speed: 0, stop: 2 },
  { turned: -5, speed: -0.1, stop: 5 },
  { turned: 500, speed: 0, stop: 0 },
  { turned: 0, speed: -9, stop: 9 },
])("a dial let go at $turned° and $speed°/ms rests on $stop", (release) => {
  expect(restingStop({ index: 4, count: 10, ...release })).toBe(release.stop);
});

it("the dial follows one to one, and resists past its ends", () => {
  expect(followed({ index: 1, turned: 10, count: 10 })).toBe(10);
  expect(followed({ index: 1, turned: 24, count: 10 })).toBeCloseTo(17);
  expect(followed({ index: 9, turned: -10, count: 10 })).toBeCloseTo(-3);
});
