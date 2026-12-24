import { expect, test } from "bun:test";

import { Suggestions } from "@arctools/arc-data/autocomplete";
import { makeFixture } from "@arctools/arc-data/testing";
import { EnrollmentSession } from "@arctools/twitch/server";
import { Array as Arr, Effect, Redacted, String as Str } from "effect";

import { botOperations } from "../src/rpc.js";

const operations = botOperations({
  account: Effect.die("Invalid RPC must not resolve the account client"),
  enrollment: Effect.die("Invalid RPC must not resolve the enrollment client"),
  data: Effect.die("Invalid RPC must not resolve the data client"),
  suggestions: Effect.die("Invalid RPC must not resolve the suggestions"),
  operatorSecret: Redacted.make("controlled-operator"),
});

for (const [label, operation] of [
  [
    "begin nonce",
    operations
      .enrollmentBegin({
        session: EnrollmentSession.make(Str.repeat(64)("a")),
        previousSession: null,
        state: "malformed",
      })
      .pipe(Effect.asVoid),
  ],
  [
    "completion nonce",
    operations
      .enrollmentComplete({
        session: EnrollmentSession.make(Str.repeat(64)("a")),
        state: "malformed",
        outcome: { kind: "denied" },
      })
      .pipe(Effect.asVoid),
  ],
  [
    "operator code",
    operations
      .completeOperatorOAuth({ state: "operator", code: "" })
      .pipe(Effect.asVoid),
  ],
] as const) {
  test(`Bot validates ${label} before selecting a Durable Object`, async () => {
    const error = await Effect.runPromise(Effect.flip(operation));
    expect(error._tag).toBe("AccountError");
    expect(error.code).toBe("input");
  });
}

test("the website's chat gets the bot's own answer, and failures as text", async () => {
  const chat = await Effect.runPromise(
    Effect.gen(function* () {
      const fixture = yield* makeFixture();

      const { answerChat, suggestNames } = botOperations({
        account: Effect.die("Chat must not resolve the account client"),
        enrollment: Effect.die("Chat must not resolve the enrollment client"),
        data: Effect.succeed(fixture.data),
        suggestions: Effect.succeed(
          Suggestions.of({
            suggest: (kind, query) =>
              Effect.succeed(
                Arr.makeBy(25, (index) => ({
                  name: `${kind} ${query} ${index}`,
                  value: "",
                })),
              ),
          }),
        ),
        operatorSecret: Redacted.make("controlled-operator"),
      });

      fixture.body({ data: [] });
      const missing = yield* answerChat({ command: "sell", input: "anvil" });
      fixture.body("not data");
      const failed = yield* answerChat({ command: "active", input: "" });
      const names = yield* suggestNames({ kind: "items", query: "ba" });

      return { missing, failed, names };
    }).pipe(Effect.scoped),
  );

  expect(chat.missing.text).toContain("No such item: anvil");
  expect(chat.failed.text).not.toBe("");
  expect(chat.names).toHaveLength(8);
  expect(chat.names[0]).toBe("items ba 0");
});
