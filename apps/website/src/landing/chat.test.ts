import { Array as Arr } from "effect";
import { expect, it } from "vitest";

import { type Exchange, commandText, posted } from "./chat";

const add = (exchanges: ReadonlyArray<Exchange>, id: number) =>
  posted(exchanges, { id, author: "you", command: "active" });

it("writes each command as its platform does", () => {
  expect(commandText("find", "twitch")).toBe("!find sensors");
  expect(commandText("event", "discord")).toBe(
    "/event event_or_map:night raid",
  );
  expect(commandText("active", "discord")).toBe("/active");
});

it("drops the oldest messages and any the bot has not answered", () => {
  const full = Arr.reduce(
    Arr.range(1, 20),
    Arr.empty<Exchange>(),
    (exchanges, id) =>
      Arr.map(add(exchanges, id), (exchange) => ({
        ...exchange,
        answered: true,
      })),
  );

  expect(full).toHaveLength(12);
  expect(full[0]?.id).toBe(9);
  const ids = Arr.map(add(add(full, 21), 22), ({ id }) => id);
  expect(ids).not.toContain(21);
  expect(ids).toHaveLength(12);
});
