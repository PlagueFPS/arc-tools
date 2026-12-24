import { expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Option } from "effect";
import { Story } from "effect/ui/testing";

import { CopyCommand, HoldCopied, ReadAnswer, TypeReply } from "./commands";
import { stops } from "./domain";
import { LandingNoDeps } from "./Landing";
import { LandingMessage, type LandingModel } from "./message";
import { followed, restingStop } from "./turnDial";

const landing = Story.make(LandingNoDeps, {});

const commands = (model: LandingModel) =>
  Arr.map(model.exchanges, ({ command }) => command);

it.effect("the chat plays every command once, then rests", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    for (const command of stops.slice(1)) {
      s.resolve(ReadAnswer, true).expectExact(TypeReply);
      expect(s.model.command).toBe(command);
      s.resolve(TypeReply, undefined).expectExact(ReadAnswer);
    }

    s.resolve(ReadAnswer, true).expectNone();
    expect(commands(s.model)).toEqual(stops);
    expect(s.model.playing).toBe(false);
  }),
);

it.effect("picking a command stops the chat from playing on", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.keepPending(ReadAnswer).send(
      LandingMessage.SelectedCommand({ command: "craft" }),
    );
    expect(s.model.exchanges.at(-1)).toMatchObject({
      author: "you",
      answered: false,
    });
    s.resolve(TypeReply, undefined);
    s.resolve(ReadAnswer, true).expectNone();
    expect(commands(s.model)).toEqual(["find", "craft"]);
  }),
);

it.effect("spinning past a stop leaves nothing in the chat", () =>
  Effect.gen(function* () {
    const s = yield* landing;

    s.resolve(ReadAnswer, false).expectNone();
    expect(s.model.playing).toBe(false);
    s.send(LandingMessage.TurnedDial({ index: 2 }));
    s.keepPending(TypeReply).send(LandingMessage.TurnedDial({ index: 3 }));
    s.resolve(TypeReply, undefined).expectNone();
    expect(commands(s.model)).toEqual(["find", "buy"]);

    s.send(LandingMessage.TurnedDial({ index: 99 })).expectNone();
    expect(s.model.command).toBe("buy");
  }),
);

it.effect("each copy restarts the timer of the Copied label", () =>
  Effect.gen(function* () {
    const s = yield* landing;
    s.resolve(ReadAnswer, false);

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
    s.resolve(ReadAnswer, false);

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
