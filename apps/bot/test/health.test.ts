/* oxlint-disable effecttsgo/node-builtin-import -- The host adapter uses Node path APIs before an Effect runtime is available. */
import { describe, expect } from "bun:test";
import { join, resolve } from "node:path";

import * as Test from "@alchemy.run/test/Bun";
import {
  AccountError,
  type AccountStatus,
  BroadcasterId,
} from "@arctools/twitch/server";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { summarizeTwitch, TwitchHealthCheck } from "../src/health.js";

const { test } = Test.make({ providers: Layer.empty });

const ready: AccountStatus = {
  stage: "prod",
  revision: "r",
  setup: "ready",
  credential: "valid",
  sender: { login: "bot", id: "100", authorized: true },
  channels: [
    {
      login: "streamer",
      id: BroadcasterId.make("200"),
      authorized: true,
      subscription: "enabled",
    },
  ],
  attempts: 0,
  credentialCheckAt: null,
};

const makeHealth = TwitchHealthCheck.pipe(
  Effect.provide(TwitchHealthCheck.layer),
);

describe("Twitch health", () => {
  test(
    "is ready only when the bot account and every channel can chat",
    Effect.sync(() => {
      expect(summarizeTwitch(ready)).toBe("ready");
      // Every restart waits for the credential's next validation.
      expect(
        summarizeTwitch({ ...ready, credential: "validation-required" }),
      ).toBe("ready");

      const sender = { login: "bot", id: "100", authorized: false };

      const broken: Partial<AccountStatus>[] = [
        { setup: "repair-required" },
        { setup: "authorization-required" },
        { setup: "pending" },
        { credential: "absent" },
        { sender: null },
        // With no channels, setup alone would still say ready.
        { sender, channels: [] },
      ];

      for (const change of broken)
        expect(summarizeTwitch({ ...ready, ...change })).toBe(
          "needs-attention",
        );
    }),
  );

  test(
    "asks the account at most once every ten seconds",
    Effect.gen(function* () {
      let calls = 0;
      let status = ready;
      const health = yield* makeHealth;

      const read = health.read(
        Effect.sync(() => {
          calls++;

          return status;
        }),
      );

      expect(yield* read).toBe("ready");
      status = { ...ready, setup: "repair-required" };
      yield* TestClock.adjust(9_999);
      expect(yield* read).toBe("ready");
      expect(calls).toBe(1);
      yield* TestClock.adjust(1);
      expect(yield* read).toBe("needs-attention");
      expect(calls).toBe(2);
    }).pipe(Effect.provide(TestClock.layer())),
  );

  test(
    "answers unavailable when the account fails or is slow",
    Effect.gen(function* () {
      const failing = yield* makeHealth;
      const broken = yield* makeHealth;
      const stuck = yield* makeHealth;

      expect(
        yield* failing.read(
          Effect.fail(new AccountError({ code: "provider" })),
        ),
      ).toBe("unavailable");
      expect(yield* broken.read(Effect.die("unreadable account record"))).toBe(
        "unavailable",
      );

      const slow = yield* stuck
        .read(Effect.never)
        .pipe(Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust(2_000);
      expect(yield* Fiber.join(slow)).toBe("unavailable");
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

const check = (answers: readonly unknown[], attempts: number) =>
  Effect.gen(function* () {
    let calls = 0;

    const server = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          port: 0,
          fetch: () =>
            Response.json(answers[Math.min(calls++, answers.length - 1)]),
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    );

    const child = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        join(
          resolve(import.meta.dir, "../../.."),
          "scripts/check-twitch-health.ts",
        ),
        "--endpoint",
        server.url.origin,
        "--revision",
        "new",
        "--attempts",
        String(attempts),
      ],
      { stdout: "pipe", stderr: "pipe" },
    );

    const [code, output] = yield* Effect.promise(() =>
      Promise.all([child.exited, new Response(child.stdout).text()]),
    );

    return { code, output, calls };
  });

describe("release check", () => {
  test(
    "waits past the old version until Twitch is ready",
    Effect.gen(function* () {
      const result = yield* check(
        [
          { revision: "old", twitch: "ready" },
          { revision: "new", twitch: "ready" },
        ],
        5,
      );

      expect(result).toEqual({
        code: 0,
        output: "Twitch is ready.\n",
        calls: 2,
      });
    }),
  );

  test(
    "warns without failing the release",
    Effect.gen(function* () {
      const [broken, unknown] = yield* Effect.all(
        [
          check([{ revision: "new", twitch: "needs-attention" }], 1),
          check([{ revision: "old", twitch: "ready" }], 1),
        ],
        { concurrency: 2 },
      );

      expect(broken).toMatchObject({ code: 0, calls: 1 });
      expect(broken.output).toStartWith("::warning ");
      expect(broken.output).toContain("not ready to chat");
      expect(unknown.code).toBe(0);
      expect(unknown.output).toContain("did not report Twitch health");
    }),
  );
});
