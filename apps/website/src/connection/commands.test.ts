import { expect, it } from "@effect/vitest";
import { Array as Arr, Deferred, Effect, Fiber, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { CheckEnrollment, ConnectionCommands, LeaveChannel } from "./commands";
import { Reply } from "./domain";

const sent: { method: string; url: string; body: string }[] = [];

const answering = (body: string, status = 200) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      sent.push({
        method: request.method,
        url: request.url,
        body: request.body._tag,
      });

      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(body, { status })),
      );
    }),
  );

const run = <A, E>(
  command: () => Effect.Effect<A, E, Layer.Success<typeof ConnectionCommands>>,
  client: Layer.Layer<HttpClient.HttpClient>,
) =>
  Effect.suspend(command).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- Each case owns its HTTP client.
    Effect.provide(ConnectionCommands.pipe(Layer.provide(client))),
  );

const check = () => CheckEnrollment.make().effect;

const leave = () => LeaveChannel.make().effect;

const json = (value: (typeof Reply.cases.Known.Type)["status"]) =>
  JSON.stringify(value);

it.effect.each([
  { kind: "pending" },
  { kind: "ready", login: "raider" },
  { kind: "failed", reason: "denied" },
] as const)("a check decodes the shared contract %j", (status) =>
  Effect.gen(function* () {
    expect(yield* run(check, answering(json(status)))).toEqual(
      Reply.Known({ status }),
    );
  }),
);

it.effect.each([
  { body: "{}", status: 401, reply: Reply.Absent() },
  { body: "{}", status: 503, reply: Reply.Unavailable() },
  { body: "{}", status: 302, reply: Reply.Unavailable() },
  {
    body: '{"sender":"private","channels":[]}',
    status: 200,
    reply: Reply.Unavailable(),
  },
  { body: "invalid JSON", status: 200, reply: Reply.Unavailable() },
])("a check reads $status $body as $reply._tag", ({ body, status, reply }) =>
  Effect.gen(function* () {
    expect(yield* run(check, answering(body, status))).toEqual(reply);
  }),
);

it.effect("Leave sends one empty POST and only trusts a left status", () =>
  Effect.gen(function* () {
    sent.length = 0;
    const left = { kind: "left", login: "raider" } as const;

    expect(yield* run(leave, answering(json(left)))).toEqual(
      Reply.Known({ status: left }),
    );
    expect(sent).toEqual([
      { method: "POST", url: "/oauth/twitch/enroll/leave", body: "Empty" },
    ]);
    expect(
      yield* run(leave, answering(json({ kind: "ready", login: "raider" }))),
    ).toEqual(Reply.Unavailable());
    expect(yield* run(leave, answering("{}", 401))).toEqual(Reply.Absent());
  }),
);

const fetching = (transport: typeof fetch) =>
  FetchHttpClient.layer.pipe(
    Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, transport)),
  );

it.effect("requests are same-origin, uncached and never redirected", () =>
  Effect.gen(function* () {
    const captured: (RequestInit | undefined)[] = [];

    const client = fetching(async (_input, options) => {
      captured.push(options);

      return Response.json({ kind: "left", login: "raider" });
    });

    yield* run(check, client);
    yield* run(leave, client);
    expect(captured).toHaveLength(2);

    for (const options of captured) {
      expect(options).toMatchObject({
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      expect(options?.body == null).toBe(true);
    }

    expect(Arr.map(captured, (options) => options?.method)).toEqual([
      "GET",
      "POST",
    ]);
  }),
);

/** A request that never answers and reports when it is aborted. */
const hanging = Effect.gen(function* () {
  const started = yield* Deferred.make<void>();
  const aborted = yield* Deferred.make<void>();

  const client = fetching(
    (_input, options) =>
      // oxlint-disable-next-line effecttsgo/new-promise -- fetch is a native Promise boundary.
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          Deferred.doneUnsafe(aborted, Effect.void);
          reject(new DOMException("Aborted", "AbortError"));
        });
        Deferred.doneUnsafe(started, Effect.void);
      }),
  );

  return { started, aborted, client };
});

it.effect("interrupting a request aborts it in the browser", () =>
  Effect.gen(function* () {
    const { started, aborted, client } = yield* hanging;
    const fiber = yield* Effect.forkChild(run(check, client));

    yield* Deferred.await(started);
    yield* Fiber.interrupt(fiber);
    yield* Deferred.await(aborted);
  }),
);

it.effect("a request gives up after twelve seconds", () =>
  Effect.gen(function* () {
    const { started, aborted, client } = yield* hanging;
    const fiber = yield* Effect.forkChild(run(check, client));

    yield* Deferred.await(started);
    yield* TestClock.adjust("12 seconds");
    expect(yield* Fiber.join(fiber)).toEqual(Reply.Unavailable());
    yield* Deferred.await(aborted);
  }),
);
