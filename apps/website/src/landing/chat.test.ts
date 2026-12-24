import { Option } from "effect";
import { expect, it } from "vitest";

import { completions, lookupIn, noteFor, questionIn, rewritten } from "./chat";

it.each([
  { text: "!find sensors", command: "find", input: "sensors" },
  { text: "/find item:light bulb", command: "find", input: "light bulb" },
  {
    text: "/event event_or_map:blue gate",
    command: "event",
    input: "blue gate",
  },
  { text: "  !SELL Battery ", command: "sell", input: "Battery" },
  { text: "!active", command: "active", input: "" },
  { text: "!active please", command: "active", input: "" },
])("$text asks the bot", ({ text, command, input }) => {
  expect(questionIn(text)).toEqual(Option.some({ command, input }));
});

it.each(["hello", "find sensors", "!drop sensors", "!find", "/find item:"])(
  "%s is not sent",
  (text) => {
    expect(questionIn(text)).toEqual(Option.none());
  },
);

it("says why a message was not sent", () => {
  expect(noteFor("hello", "twitch")).toContain("!find sensors");
  expect(noteFor("!craft", "discord")).toContain("/craft item:<item>");
});

it("looks names up only while one is being typed", () => {
  expect(lookupIn("!loot ba")).toEqual(
    Option.some({ kind: "arcs", query: "ba" }),
  );
  expect(lookupIn("!loot ")).toEqual(Option.none());
  expect(lookupIn("!active")).toEqual(Option.none());
});

it("finishes the command first, then its name", () => {
  const complete = (draft: string, names: ReadonlyArray<string> = []) =>
    completions({ draft, names, platform: "twitch" });

  expect(complete("")).toHaveLength(10);
  expect(complete("!rec")).toEqual(["!recycle ", "!recycleto "]);
  expect(complete("!sell ")).toEqual(["!sell sensors"]);
  // Names found for an older draft drop out as typing goes on.
  expect(complete("!sell bat", ["Battery", "Bandage"])).toEqual([
    "!sell Battery",
  ]);
  expect(complete("hello")).toEqual([]);
});

it("rewrites a sent command for the other platform", () => {
  expect(rewritten("!find light bulb", "discord")).toBe(
    "/find item:light bulb",
  );
  expect(rewritten("/event event_or_map:dam", "twitch")).toBe("!event dam");
  expect(rewritten("!active", "discord")).toBe("/active");
  expect(rewritten("hello", "discord")).toBe("hello");
});
