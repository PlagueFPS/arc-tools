import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { CheckBot, OwnerCommands, RepairBot, SignOut } from "./commands";
import { Reply } from "./domain";

const view = { kind: "not-owner", login: "other", id: "43" } as const;

it.effect.each([
  { status: 200, body: JSON.stringify(view), reply: Reply.Known({ view }) },
  { status: 200, body: '{"kind":"owner"}', reply: Reply.Unavailable() },
  { status: 401, body: null, reply: Reply.Absent() },
  { status: 403, body: null, reply: Reply.Unavailable() },
  { status: 503, body: null, reply: Reply.Unavailable() },
])("owner requests read $status as $reply._tag", ({ status, body, reply }) =>
  Effect.gen(function* () {
    const sent: string[] = [];

    const client = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        sent.push(`${request.method} ${request.url}`);

        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(body, { status })),
        );
      }),
    );

    const replies = yield* Effect.all([
      Effect.suspend(() => CheckBot.make().effect),
      Effect.suspend(() => RepairBot.make().effect),
      Effect.suspend(() => SignOut.make().effect),
    ]).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- Each case owns its HTTP client.
      Effect.provide(OwnerCommands.pipe(Layer.provide(client))),
    );

    expect(replies).toEqual([reply, reply, reply]);
    expect(sent).toEqual([
      "GET /api/owner/status",
      "POST /api/owner/repair",
      "POST /api/owner/sign-out",
    ]);
  }),
);
