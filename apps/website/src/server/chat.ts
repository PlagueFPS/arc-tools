import type { BotOperations } from "@arctools/bot-contracts";
import { ChatLookup, ChatQuestion } from "@arctools/bot-contracts/chat";
import { Effect, Option, Record as Rec, Schema } from "effect";

import type { WebsiteUnavailable } from "./errors.js";

const headers = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const refuse = (status: number, extra: Record<string, string> = {}) =>
  new Response(null, {
    status,
    headers: { ...headers, "Cache-Control": "no-store", ...extra },
  });

/**
 * Lets the home page's chat ask Bot. Anyone can reach these, so they only read
 * public game data, and each visitor has an allowance.
 */
export const chatHttp = <R>(
  client: Effect.Effect<BotOperations, WebsiteUnavailable, R>,
  allowed: (visitor: string) => Effect.Effect<boolean, WebsiteUnavailable, R>,
) => {
  const endpoint = <Query, Answer>(options: {
    readonly query: Schema.Codec<Query, unknown>;
    /** How long a browser may reuse an answer, in seconds. */
    readonly maxAge: number;
    readonly answer: (
      bot: BotOperations,
      query: Query,
    ) => Effect.Effect<Answer>;
  }) =>
    Effect.fnUntraced(
      function* (request: Request) {
        if (request.method !== "GET") return refuse(405, { Allow: "GET" });

        const site = request.headers.get("sec-fetch-site");

        if (site !== null && site !== "same-origin") return refuse(403);

        const query = yield* Schema.decodeUnknownEffect(options.query)(
          Rec.fromEntries(new URL(request.url).searchParams),
        ).pipe(Effect.option);

        if (Option.isNone(query)) return refuse(400);

        const visitor = request.headers.get("cf-connecting-ip") ?? "unknown";

        if (!(yield* allowed(visitor)))
          return refuse(429, { "Retry-After": "60" });

        const answer = yield* options.answer(yield* client, query.value);

        return Response.json(answer, {
          headers: {
            ...headers,
            "Cache-Control": `private, max-age=${options.maxAge}`,
          },
        });
      },
      (effect) =>
        effect.pipe(
          Effect.timeout(6_000),
          Effect.catchCause(() => Effect.succeed(refuse(503))),
        ),
    );

  return {
    answer: endpoint({
      query: ChatQuestion,
      // Event answers count down in minutes.
      maxAge: 30,
      answer: (bot, question) => bot.answerChat(question),
    }),
    names: endpoint({
      query: ChatLookup,
      maxAge: 3_600,
      answer: (bot, lookup) => bot.suggestNames(lookup),
    }),
  };
};
