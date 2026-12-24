import type { BotOperations } from "@arctools/bot-contracts";
import { Effect, String as Str } from "effect";
import { expect, test } from "vitest";

import { chatHttp } from "./chat.js";
import { WebsiteUnavailable } from "./errors.js";

const unused = () => Effect.die("Chat reached an account operation");

const bot: BotOperations = {
  enrollmentBegin: unused,
  enrollmentComplete: unused,
  enrollmentLeave: unused,
  enrollmentStatus: unused,
  completeOperatorOAuth: unused,
  answerChat: ({ command, input }) =>
    Effect.succeed({ text: `${command}:${input}` }),
  suggestNames: ({ kind, query }) => Effect.succeed([`${kind}:${query}`]),
};

const http = chatHttp(Effect.succeed(bot), () => Effect.succeed(true));

const get = (query: string, init?: RequestInit) =>
  new Request(`https://website.invalid/chat?${query}`, init);

test("an answer and names come from Bot and may be reused briefly", async () => {
  const answer = await Effect.runPromise(
    http.answer(get("command=find&input=light+bulb")),
  );

  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ text: "find:light bulb" });
  expect(answer.headers.get("cache-control")).toBe("private, max-age=30");

  const names = await Effect.runPromise(
    http.names(get("kind=items&query=bat")),
  );

  expect(await names.json()).toEqual(["items:bat"]);
});

test.each([
  ["an unknown command", get("command=drop&input="), 400],
  ["a missing input", get("command=find"), 400],
  [
    "an oversized input",
    get(`command=find&input=${Str.repeat(101)("a")}`),
    400,
  ],
  ["a POST", get("command=active&input=", { method: "POST" }), 405],
  [
    "another site",
    get("command=active&input=", {
      headers: { "sec-fetch-site": "cross-site" },
    }),
    403,
  ],
])("%s never reaches Bot", async (_, request, status) => {
  const guarded = chatHttp(Effect.die("Bot was reached"), () =>
    Effect.succeed(true),
  );

  const response = await Effect.runPromise(guarded.answer(request));
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("each visitor has an allowance", async () => {
  const seen: string[] = [];

  const limited = chatHttp(Effect.die("Bot was reached"), (visitor) =>
    Effect.sync(() => {
      seen.push(visitor);

      return false;
    }),
  );

  const response = await Effect.runPromise(
    limited.answer(
      get("command=active&input=", {
        headers: { "cf-connecting-ip": "192.0.2.1" },
      }),
    ),
  );

  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("60");
  expect(seen).toEqual(["192.0.2.1"]);
});

test("a missing Bot binding is a 503", async () => {
  const missing = chatHttp(new WebsiteUnavailable(), () =>
    Effect.succeed(true),
  );

  expect(
    (await Effect.runPromise(missing.answer(get("command=active&input="))))
      .status,
  ).toBe(503);
});
