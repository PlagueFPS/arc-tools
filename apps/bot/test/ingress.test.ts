/* oxlint-disable effecttsgo/global-date-in-effect -- Host timestamps record real transport and deadline evidence independently of the injected test clock. */
/* oxlint-disable effecttsgo/strict-effect-provide -- Each isolated test or fixture is an entry point that owns its injected layer scope. */
import { describe, expect } from "bun:test";

import * as Test from "@alchemy.run/test/Bun";
import {
  Suggestions,
  type SuggestionKind,
} from "@arctools/arc-data/autocomplete";
import { botOrigin } from "@arctools/bot-contracts/origins";
import {
  type Account,
  InstallationId,
  AccountError,
  AccountStatus,
  type SubscriptionDelivery,
  TwitchAccount,
} from "@arctools/twitch/server";
import { cryptoLayer } from "@arctools/utils/crypto";
import {
  Array as Arr,
  Result,
  Option,
  Clock,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schema,
  Record as Rec,
  String as Str,
} from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { TestClock } from "effect/testing";

import { makeFixture as cacheFixture } from "../../../packages/arc-data/test/cache-fixture.js";
import {
  discordCommand,
  discordPublicKey,
  negativeFutureStamp,
  signDiscord,
  signTwitch,
  twitchEvent,
} from "../../../tests/cloud/signatures.js";
import { BotApi } from "../src/api.js";
import {
  ingressPolicy,
  IngressError,
  readBody,
} from "../src/ingress/authenticate.js";
import { ConfirmedSubscriptions } from "../src/ingress/confirmed-subscriptions.js";
import { ingressHandlers } from "../src/ingress/handlers.js";
import { parseTwitchCommand } from "../src/ingress/twitch.js";
import { operatorHandlers } from "../src/operator/handlers.js";
import { discordResponse } from "../src/presentation.js";
import {
  TenantError,
  type TenantService,
  Tenants,
} from "../src/tenant/contracts.js";
import { identity } from "./subscription-fixture.js";
import { tenantFixture } from "./tenant-fixture.js";

const { test } = Test.make({ providers: Layer.empty });

const callback = "https://bot.invalid/webhooks/twitch";

const encode = (value: Schema.Json) =>
  new TextEncoder().encode(
    Schema.is(Schema.String)(value) ? value : JSON.stringify(value),
  );

const fixture = Effect.fnUntraced(function* (
  options: {
    suggestions?: Effect.Success<typeof Suggestions>;
    setupError?: AccountError["code"];
    receivedAt?: number;
    confirmed?: Layer.Layer<ConfirmedSubscriptions>;
    source?: "ready" | "pending";
    tenants?: Partial<TenantService>;
    observation?: (
      input: SubscriptionDelivery,
    ) => Effect.Effect<void, AccountError>;
  } = {},
) {
  const now = options.receivedAt ?? Date.now();
  const admissions: unknown[] = [];
  const observations: SubscriptionDelivery[] = [];
  let reads = 0;
  let setups = 0;

  const status = yield* Schema.decodeEffect(AccountStatus)({
    stage: identity.stage,
    revision: "r",
    setup: "ready",
    credential: "valid",
    sender: { id: "100", login: "fixture_sender", authorized: true },
    channels: [
      {
        id: "200",
        login: "fixture_channel",
        authorized: true,
        subscription: "enabled",
      },
    ],
    attempts: 0,
    credentialCheckAt: null,
  });

  const account: Account = {
    status: Effect.sync(() => {
      reads++;

      return status;
    }),
    dispatch: () => Effect.succeed({ kind: "rejected" }),
    setup: Effect.fnUntraced(function* () {
      setups++;

      return yield* new AccountError({
        code: options.setupError ?? "configuration",
      });
    }),
    completeOAuth: () => new AccountError({ code: "configuration" }),
    observeSubscription: (input) =>
      Effect.sync(() => {
        observations.push(input);
      }).pipe(
        Effect.andThen(options.observation?.(input) ?? Effect.void),
        Effect.as(
          input.broadcasterId !== "200" || input.senderId !== "100"
            ? ({ kind: "unknown" } as const)
            : options.source === "pending"
              ? ({ kind: "observed" } as const)
              : ({
                  kind: "ready",
                  source: {
                    installationId: InstallationId.make("fixture-install"),
                    subscriptionId: input.id,
                  },
                } as const),
        ),
      ),
  };

  const tenants = Tenants.of({
    acceptTwitch: (receipt) =>
      Effect.sync(() => {
        admissions.push(receipt);

        return { kind: "accepted" };
      }),
    respondDiscord: (receipt) =>
      Effect.sync(() => {
        admissions.push(receipt);

        return discordResponse("Sensors can be sold for 10 coins each");
      }),
    ...options.tenants,
  });

  const handlers = HttpApiBuilder.layer(BotApi).pipe(
    Layer.provide(
      HttpApiBuilder.group(BotApi, "health", (handlers) =>
        handlers.handle("health", () =>
          Effect.succeed({
            status: "ready",
            stage: identity.stage,
            revision: "r",
            manifestHash: "h",
            twitch: "ready",
          }),
        ),
      ),
    ),
    Layer.provide(operatorHandlers(identity.stage, Redacted.make("operator"))),
    Layer.provide(
      ingressHandlers({
        identity,
        twitchSigningSecret: Redacted.make("fixture-signing"),
        discordPublicKey,
        callback,
        receivedAt: now,
      }),
    ),
    Layer.provide(Layer.succeed(TwitchAccount, account)),
    Layer.provide(Layer.succeed(Tenants, tenants)),
    Layer.provide(options.confirmed ?? ConfirmedSubscriptions.layer),
    Layer.provide(cryptoLayer),
    Layer.provide(
      Layer.succeed(
        Suggestions,
        options.suggestions ?? { suggest: () => Effect.succeed([]) },
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  const app = HttpRouter.toWebHandler(handlers, { disableLogger: true });
  yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));

  const handle = (request: Request) =>
    Effect.promise(() => app.handler(request));

  const request = (
    path: string,
    body: Uint8Array,
    headers: Record<string, string>,
  ) =>
    handle(
      new Request(`https://bot.invalid${path}`, {
        method: "POST",
        body: new Uint8Array(body),
        headers,
      }),
    );

  const discord = Effect.fnUntraced(function* (
    value: Schema.Json,
    timestamp = now,
  ) {
    const body = encode(value);

    return yield* request(
      "/interactions/discord",
      body,
      yield* signDiscord(body, timestamp),
    );
  });

  const twitch = Effect.fnUntraced(function* (
    value: Schema.Json,
    timestamp = now,
    type = "notification",
  ) {
    const body = encode(value);

    return yield* request(
      "/webhooks/twitch",
      body,
      yield* signTwitch(body, "event", timestamp, type),
    );
  });

  return {
    receivedAt: now,
    handle,
    request,
    discord,
    twitch,
    admissions,
    observations,
    reads: () => reads,
    setups: () => setups,
  };
});

const json = (response: Response) => Effect.promise(() => response.json());

describe("signed HttpApi ingress", () => {
  test(
    "Ed25519 PING preserves raw whitespace and needs no guild or tenant",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();

        const body = encode(
          ' { "application_id" : "fixture-discord", "type" : 1 }\r\n',
        );

        const signed = yield* signDiscord(body, f.receivedAt);
        expect(
          yield* json(yield* f.request("/interactions/discord", body, signed)),
        ).toEqual({ type: 1 });
        expect(
          (yield* f.request(
            "/interactions/discord",
            encode(
              yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(
                new TextDecoder().decode(body),
              ).pipe(Effect.orDie),
            ),
            signed,
          )).status,
        ).toBe(401);
        expect(f.admissions).toEqual([]);
        expect(f.reads()).toBe(0);
      }),
    ),
  );
  test(
    "invalid signatures, stale and future timestamps never read account or tenant state",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const body = encode(twitchEvent("message"));
        expect((yield* f.request("/webhooks/twitch", body, {})).status).toBe(
          401,
        );
        expect(
          (yield* f.twitch(twitchEvent("message"), f.receivedAt - 600001))
            .status,
        ).toBe(401);
        expect(
          (yield* f.twitch(twitchEvent("message"), f.receivedAt + 30001))
            .status,
        ).toBe(401);
        expect(
          (yield* f.discord(discordCommand("id"), f.receivedAt - 301000))
            .status,
        ).toBe(401);
        expect(
          (yield* f.discord(discordCommand("id"), f.receivedAt + 31000)).status,
        ).toBe(401);
        expect(f.admissions).toEqual([]);
        expect(f.reads()).toBe(0);
      }),
    ),
  );
  test(
    "bounded original bytes reject oversize, invalid UTF-8 and malformed JSON with distinct HTTP errors",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const huge = encode(Str.repeat(65537)("x"));
        expect(
          (yield* f.request("/interactions/discord", huge, {})).status,
        ).toBe(413);
        const bad = new Uint8Array([255, 0, 13, 10]);
        expect(
          (yield* f.request(
            "/interactions/discord",
            bad,
            yield* signDiscord(bad, f.receivedAt),
          )).status,
        ).toBe(400);
        expect((yield* f.discord("{")).status).toBe(400);
        expect(f.admissions).toEqual([]);
        expect(f.reads()).toBe(0);
      }),
    ),
  );
  test(
    "Discord application, guild installation, member and slash context reject privately without allocating a tenant",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();

        for (const extra of [
          { application_id: "other" },
          { guild_id: undefined },
          { context: 1 },
          { member: undefined },
          { authorizing_integration_owners: { "0": "elsewhere" } },
          { data: { name: "sell", type: 2 } },
          { data: { name: "missing", type: 1 } },
        ]) {
          const response = yield* f.discord(
            yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({
              ...discordCommand("id"),
              ...extra,
            }).pipe(Effect.orDie),
          );

          expect(response.status).toBe(200);
          expect(yield* json(response)).toMatchObject({
            type: 4,
            data: {
              flags: 64,
              allowed_mentions: { parse: [], replied_user: false },
            },
          });
        }

        expect(f.admissions).toEqual([]);
        expect(yield* json(yield* f.discord(discordCommand("good")))).toEqual(
          discordResponse("Sensors can be sold for 10 coins each"),
        );
        expect(f.admissions).toHaveLength(1);
        expect(
          yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
            f.admissions,
          ).pipe(Effect.orDie),
        ).not.toContain("CANARY");
      }),
    ),
  );
  test(
    "slash options trim before empty values are omitted from the invocation",
    Effect.gen(function* () {
      const f = yield* fixture();

      const options: ReadonlyArray<readonly [string, string, string]> = [
        ["blank", " \t ", ""],
        ["trimmed", "  sensors\t ", "sensors"],
        ["internal", " heavy  gun parts ", "heavy  gun parts"],
      ];

      for (const [id, input, expected] of options) {
        expect(
          (yield* f.discord(discordCommand(id, "sell", input))).status,
        ).toBe(200);
        expect(f.admissions.at(-1)).toMatchObject({
          id,
          invocation: { command: "sell", input: expected },
        });
      }

      expect(f.admissions).toHaveLength(3);
    }),
  );
  test(
    "authentication header schema failures stay 401 before account reads",
    Effect.gen(function* () {
      const f = yield* fixture();
      const body = encode(twitchEvent("headers"));
      const twitch = yield* signTwitch(body, "event", f.receivedAt);

      for (const headers of [
        { ...twitch, "twitch-eventsub-message-id": "" },
        {
          ...twitch,
          "twitch-eventsub-message-id": Str.repeat(129)("x"),
        },
        { ...twitch, "twitch-eventsub-message-timestamp": "123" },
        {
          ...twitch,
          "twitch-eventsub-message-signature": `sha256=${Str.repeat(64)("g")}`,
        },
      ])
        expect(
          (yield* f.request("/webhooks/twitch", body, headers)).status,
        ).toBe(401);
      const discordBody = encode(discordCommand("headers"));
      const discord = yield* signDiscord(discordBody, f.receivedAt);

      for (const headers of [
        {},
        { ...discord, "x-signature-timestamp": "" },
        { ...discord, "x-signature-timestamp": "1.5" },
        { ...discord, "x-signature-ed25519": Str.repeat(128)("g") },
      ])
        expect(
          (yield* f.request("/interactions/discord", discordBody, headers))
            .status,
        ).toBe(401);
      expect(f.reads()).toBe(0);
      expect(f.admissions).toEqual([]);
    }),
  );
  test(
    "signed delivery-type errors retain their validation position and never observe or admit",
    Effect.gen(function* () {
      const f = yield* fixture();
      const body = encode(twitchEvent("delivery"));
      const signed = yield* signTwitch(body, "event", f.receivedAt);
      expect(
        (yield* f.request("/webhooks/twitch", body, {
          ...signed,
          "twitch-eventsub-subscription-version": "2",
        })).status,
      ).toBe(400);
      expect(f.reads()).toBe(0);

      for (const type of ["", "unknown", "Notification"])
        expect(
          (yield* f.request("/webhooks/twitch", body, {
            ...signed,
            "twitch-eventsub-message-type": type,
          })).status,
        ).toBe(400);
      expect(f.reads()).toBe(0);
      expect(f.observations).toEqual([]);
      expect(f.admissions).toEqual([]);
    }),
  );
  test(
    "ordinary chat and unknown commands allocate no tenant",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();

        for (const text of ["hello", "!unknown sensors", "ARC: !sell sensors"])
          expect((yield* f.twitch(twitchEvent(text, text))).status).toBe(204);
        expect(f.admissions).toEqual([]);
        expect(
          (yield* f.twitch(twitchEvent("personal", "!SeLl   sensors "))).status,
        ).toBe(204);
        expect(f.admissions).toMatchObject([
          {
            invocation: { command: "sell", input: "sensors" },
            receivedAt: f.receivedAt,
          },
        ]);
        expect(f.observations).toHaveLength(2);
        expect(f.reads()).toBe(0);
        expect(parseTwitchCommand("ordinary chat")).toEqual(Option.none());
        expect(parseTwitchCommand("!unknown")).toEqual(Option.none());
        expect(parseTwitchCommand(`!sell ${Str.repeat(257)("x")}`)).toEqual(
          Option.none(),
        );
        expect(parseTwitchCommand("!recycleto  heavy gun parts")).toEqual(
          Option.some({
            command: "recycleto",
            input: "heavy gun parts",
          }),
        );
      }),
    ),
  );
  test(
    "ordinary chat stops calling the account only while its subscription is confirmed",
    Effect.scoped(
      Effect.gen(function* () {
        const pending = yield* fixture({ source: "pending" });

        for (const text of ["one", "two"])
          expect((yield* pending.twitch(twitchEvent(text, text))).status).toBe(
            204,
          );
        expect(pending.observations).toHaveLength(2);

        const confirmed = Layer.succeed(
          ConfirmedSubscriptions,
          yield* ConfirmedSubscriptions.pipe(
            Effect.provide(ConfirmedSubscriptions.layer),
          ),
        );

        const receivedAt = pending.receivedAt;
        const first = yield* fixture({ confirmed, receivedAt });
        yield* first.twitch(twitchEvent("one", "one"));
        yield* first.twitch(twitchEvent("two", "two"));
        expect(first.observations).toHaveLength(1);

        const later = yield* fixture({
          confirmed,
          receivedAt: receivedAt + 60_000,
        });

        yield* later.twitch(twitchEvent("three", "three"));
        yield* later.twitch(twitchEvent("four", "four"));
        expect(later.observations).toHaveLength(1);

        const event = twitchEvent("revoked");
        expect(
          (yield* later.twitch(
            {
              subscription: {
                ...event.subscription,
                status: "authorization_revoked",
              },
            },
            later.receivedAt,
            "revocation",
          )).status,
        ).toBe(204);
        expect(later.observations).toHaveLength(2);
      }),
    ),
  );
  test(
    "Twitch validates signed subscription and event context before tenant allocation",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const event = twitchEvent("message");

        for (const value of [
          { ...event, subscription: { ...event.subscription, version: "2" } },
          {
            ...event,
            subscription: {
              ...event.subscription,
              condition: { broadcaster_user_id: "999", user_id: "100" },
            },
          },
          {
            ...event,
            subscription: {
              ...event.subscription,
              transport: {
                method: "webhook",
                callback: "https://other.invalid",
              },
            },
          },
        ])
          expect((yield* f.twitch(value)).status).toBe(400);
        expect(f.admissions).toEqual([]);
      }),
    ),
  );
  test(
    "each delivery asks the account once and an unknown channel is refused",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const event = twitchEvent("message", "!sell sensors");

        expect((yield* f.twitch(event)).status).toBe(204);
        expect(f.observations).toHaveLength(1);
        expect(f.reads()).toBe(0);
        expect(f.admissions).toHaveLength(1);

        const unknown = {
          ...event.subscription,
          condition: { broadcaster_user_id: "999", user_id: "100" },
        };

        const challenge = yield* f.twitch(
          {
            subscription: {
              ...unknown,
              status: "webhook_callback_verification_pending",
            },
            challenge: "never-answered",
          },
          f.receivedAt,
          "webhook_callback_verification",
        );

        expect(challenge.status).toBe(400);
        expect(yield* Effect.promise(() => challenge.text())).not.toContain(
          "never-answered",
        );
        expect(
          (yield* f.twitch({
            subscription: unknown,
            event: { ...event.event, broadcaster_user_id: "999" },
          })).status,
        ).toBe(400);
        expect(
          (yield* f.twitch({
            ...event,
            subscription: {
              ...event.subscription,
              condition: { broadcaster_user_id: "200", user_id: "999" },
            },
          })).status,
        ).toBe(400);
        expect(f.observations).toHaveLength(4);
        expect(f.reads()).toBe(0);
        expect(f.admissions).toHaveLength(1);
      }),
    ),
  );
  test(
    "a delivery the account cannot judge yet is retried by Twitch",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture({
          observation: () => new AccountError({ code: "stale" }),
        });

        const event = twitchEvent("message", "!sell sensors");
        expect((yield* f.twitch(event)).status).toBe(503);
        expect(f.admissions).toEqual([]);
      }),
    ),
  );
  test(
    "commands keep working after a broadcaster changes their login",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const event = twitchEvent("renamed", "!sell sensors");

        const response = yield* f.twitch({
          ...event,
          event: { ...event.event, broadcaster_user_login: "new_login" },
        });

        expect(response.status).toBe(204);
        expect(f.observations).toMatchObject([
          { broadcasterId: "200", broadcasterLogin: "new_login" },
        ]);
        expect(f.admissions).toHaveLength(1);
      }),
    ),
  );
  test(
    "challenges observe pending and return exact bytes; revocation persistence failure prevents acknowledgement",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture();
        const event = twitchEvent("message");

        const challenge = {
          subscription: {
            ...event.subscription,
            status: "webhook_callback_verification_pending",
          },
          challenge: "challenge-👋",
        };

        const response = yield* f.twitch(
          challenge,
          f.receivedAt,
          "webhook_callback_verification",
        );

        expect(response.status).toBe(200);
        expect(yield* Effect.promise(() => response.text())).toBe(
          "challenge-👋",
        );
        expect(f.observations[0]).toMatchObject({
          status: "webhook_callback_verification_pending",
          callback,
        });
        expect(f.observations[0]?.binding).toHaveLength(64);

        const blocked = yield* fixture({
          observation: () => new AccountError({ code: "provider" }),
        });

        expect(
          (yield* blocked.twitch(
            {
              subscription: {
                ...event.subscription,
                status: "authorization_revoked",
              },
            },
            f.receivedAt,
            "revocation",
          )).status,
        ).toBe(503);
        expect(blocked.admissions).toEqual([]);
      }),
    ),
  );
  test(
    "a refused Twitch command is acknowledged, while an unreachable tenant asks Twitch to retry",
    Effect.scoped(
      Effect.gen(function* () {
        for (const [code, status] of [
          ["capacity", 204],
          ["conflict", 204],
          ["input", 204],
          ["unavailable", 503],
        ] as const) {
          const f = yield* fixture({
            tenants: { acceptTwitch: () => new TenantError({ code }) },
          });

          expect([
            code,
            (yield* f.twitch(twitchEvent("message"))).status,
          ]).toEqual([code, status]);
        }

        const defect = yield* fixture({
          tenants: { acceptTwitch: () => Effect.die("synthetic RPC failure") },
        });

        expect((yield* defect.twitch(twitchEvent("message"))).status).toBe(503);
      }),
    ),
  );
  test(
    "an unknown tenant RPC failure becomes a deterministic private initial response",
    Effect.scoped(
      Effect.gen(function* () {
        const f = yield* fixture({
          tenants: {
            respondDiscord: () => Effect.die("synthetic RPC failure"),
          },
        });

        const response = yield* f.discord(discordCommand("id"));
        expect(response.status).toBe(200);
        expect(yield* json(response)).toEqual(
          discordResponse(
            "I couldn't finish that command in time. Please try again.",
            true,
          ),
        );
      }),
    ),
  );
  test(
    "tagged tenant failures preserve only their known code in the private fallback",
    Effect.gen(function* () {
      const f = yield* fixture({
        tenants: {
          respondDiscord: () => new TenantError({ code: "capacity" }),
        },
      });

      const response = yield* f.discord(discordCommand("capacity"));
      expect(response.headers.get("x-arc-command-code")).toBe("capacity");
      expect(yield* json(response)).toEqual(
        discordResponse(
          "I couldn't finish that command in time. Please try again.",
          true,
        ),
      );

      const unknown = yield* fixture({
        tenants: {
          respondDiscord: () =>
            Effect.die(
              Schema.TaggedStruct("TenantError", { code: Schema.String }).make({
                code: "CANARY-SECRET",
              }),
            ),
        },
      });

      const failed = yield* unknown.discord(discordCommand("unknown"));
      expect(failed.headers.get("x-arc-command-code")).toBe("rpc-defect");
      expect(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
          yield* json(failed),
        ).pipe(Effect.orDie),
      ).not.toContain("CANARY-SECRET");
    }),
  );
  test(
    "one deployed origin controls callbacks and local tunnels must be explicit validated HTTPS origins",
    Effect.sync(() => {
      expect(
        botOrigin("prod", "https://bot.example/", "https://bot.example"),
      ).toBe("https://bot.example");
      expect(
        botOrigin(
          "local-angel",
          "http://localhost:8787",
          "https://tunnel.example",
        ),
      ).toBe("https://tunnel.example");

      for (const origin of [
        "http://other.example",
        "https://other.example/path",
        "https://user:pass@other.example",
        "https://other.example?x=1",
      ])
        expect(() =>
          botOrigin("prod", "https://bot.example", origin),
        ).toThrow();
      expect(() =>
        botOrigin("prod", "https://bot.example", "https://other.example"),
      ).toThrow();
      expect(() =>
        botOrigin("local-angel", "http://localhost:8787", ""),
      ).toThrow();
    }),
  );
});

test(
  "an unfinished raw body is interrupted at its bounded read timeout",
  Effect.gen(function* () {
    let canceled = false;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([123]));
      },
      cancel() {
        canceled = true;
      },
    });

    const request = HttpServerRequest.fromWeb(
      new Request("https://bot.invalid/interactions/discord", {
        method: "POST",
        body: stream,
      }),
    );

    const result = yield* readBody(request).pipe(
      Effect.result,
      Effect.forkChild,
    );

    yield* TestClock.adjust(750);
    expect(yield* Fiber.join(result)).toMatchObject(
      Result.fail({ status: 408 }),
    );
    expect(canceled).toBeTrue();
  }).pipe(Effect.provide(TestClock.layer())),
);

test(
  "ingress preserves every byte at the exact limit across chunks",
  Effect.gen(function* () {
    const bytes = Uint8Array.from(
      { length: ingressPolicy.maxBytes },
      (_, index) => index % 256,
    );

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 1));
        controller.enqueue(bytes.slice(1, 65));
        controller.enqueue(bytes.slice(65));
        controller.close();
      },
    });

    const input = HttpServerRequest.fromWeb(
      new Request("https://bot.invalid/interactions/discord", {
        method: "POST",
        headers: { "content-length": String(ingressPolicy.maxBytes) },
        body,
      }),
    );

    expect(yield* readBody(input)).toEqual(bytes);
  }),
);

test(
  "ingress one-byte overflow is a typed 413 and cancels the unread body",
  Effect.gen(function* () {
    let canceled = false;

    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(ingressPolicy.maxBytes));
        controller.enqueue(new Uint8Array(1));
      },
      cancel() {
        canceled = true;
      },
    });

    const input = HttpServerRequest.fromWeb(
      new Request("https://bot.invalid/interactions/discord", {
        method: "POST",
        body,
      }),
    );

    expect(yield* readBody(input).pipe(Effect.result)).toMatchObject(
      Result.fail(new IngressError({ status: 413 })),
    );
    expect(canceled).toBeTrue();
  }),
);

test(
  "ingress validates content length before reading and maps stream errors to 400",
  Effect.gen(function* () {
    for (const [length, status] of [
      ["", 400],
      ["-1", 400],
      ["1.5", 400],
      ["invalid", 400],
      [String(ingressPolicy.maxBytes + 1), 413],
    ]) {
      let reads = 0;

      const input = HttpServerRequest.fromWeb(
        new Request("https://bot.invalid/interactions/discord", {
          method: "POST",
          headers: { "content-length": String(length) },
          body: new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                reads++;
                controller.enqueue(encode("{}"));
                controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
        }),
      );

      expect(yield* readBody(input).pipe(Effect.result)).toMatchObject(
        Result.fail({ status }),
      );
      expect(reads).toBe(0);
    }

    const input = HttpServerRequest.fromWeb(
      new Request("https://bot.invalid/interactions/discord", {
        method: "POST",
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("connection failed"));
          },
        }),
      }),
    );

    expect(yield* readBody(input).pipe(Effect.result)).toMatchObject(
      Result.fail(new IngressError({ status: 400 })),
    );
  }),
);

test(
  "signed ingress preserves whitespace and split UTF-8 bytes before parsing",
  Effect.gen(function* () {
    const f = yield* fixture();

    const discord = encode(
      ' { "application_id" : "fixture-discord", "type" : 1, "extra": "雪🙂" }\r\n',
    );

    const twitch = encode(
      ` ${yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(twitchEvent("utf8", "!sell 雪🙂")).pipe(Effect.orDie)}\r\n`,
    );

    for (const [path, bytes, headers, status] of [
      [
        "/interactions/discord",
        discord,
        yield* signDiscord(discord, f.receivedAt),
        200,
      ],
      [
        "/webhooks/twitch",
        twitch,
        yield* signTwitch(twitch, "utf8", f.receivedAt),
        204,
      ],
    ] as const) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      });

      const response = yield* f.handle(
        new Request(`https://bot.invalid${path}`, {
          method: "POST",
          headers,
          body,
        }),
      );

      expect(response.status).toBe(status);
      expect(
        (yield* f.request(
          path,
          encode(
            yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(
              new TextDecoder().decode(bytes),
            ).pipe(Effect.orDie),
          ),
          headers,
        )).status,
      ).toBe(401);
      expect((yield* f.request(path, encode("{"), {})).status).toBe(401);
    }

    expect(f.admissions).toHaveLength(1);
    expect(f.admissions[0]).toMatchObject({
      invocation: { command: "sell", input: "雪🙂" },
    });
  }),
);

test(
  "ingress returns HTTP 408 and cancels an unfinished request body",
  Effect.gen(function* () {
    const f = yield* fixture();
    let canceled = false;

    const response = yield* f.handle(
      new Request("https://bot.invalid/interactions/discord", {
        method: "POST",
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encode("{"));
          },
          cancel() {
            canceled = true;
          },
        }),
      }),
    );

    expect(response.status).toBe(408);
    expect(canceled).toBeTrue();
    expect(f.reads()).toBe(0);
    expect(f.admissions).toEqual([]);
  }),
);

test(
  "operator body limits preserve success, authorization and external error mappings",
  Effect.gen(function* () {
    const f = yield* fixture();

    const input = yield* Schema.encodeEffect(
      Schema.fromJsonString(Schema.Unknown),
    )({ stage: identity.stage }).pipe(Effect.orDie);

    const body = encode(
      input + Str.repeat(4096 - encode(input).byteLength)(" "),
    );

    const authorization = { authorization: "Bearer operator" };
    const accepted = yield* f.request("/ops/status", body, authorization);
    expect(accepted.status).toBe(200);
    expect(yield* json(accepted)).toMatchObject({ stage: identity.stage });
    expect((yield* f.request("/ops/status", body, {})).status).toBe(401);

    const overflow = yield* f.request(
      "/ops/status",
      encode(new TextDecoder().decode(body) + " "),
      authorization,
    );

    expect(overflow.status).toBe(413);
    expect(overflow.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(overflow.headers.get("cache-control")).toBe("no-store");
    expect(yield* json(overflow)).toEqual({
      type: "urn:arctools:problem:operator-body-too-large",
      status: 413,
      title: "The request body exceeds 4096 bytes.",
      error: "body-too-large",
    });
    expect(
      (yield* f.request(
        "/ops/setup",
        encode(new TextDecoder().decode(body) + " "),
        authorization,
      )).status,
    ).toBe(413);

    const malformed = yield* f.request(
      "/ops/status",
      encode("{"),
      authorization,
    );

    expect(malformed.status).toBe(400);
    expect(yield* json(malformed)).toEqual({
      type: "urn:arctools:problem:operator-invalid-request",
      status: 400,
      title: "The request must contain a valid stage as JSON.",
      error: "invalid-request",
    });

    const mismatch = yield* f.request(
      "/ops/status",
      encode({ stage: "staging" }),
      authorization,
    );

    expect(mismatch.status).toBe(409);
    expect(yield* json(mismatch)).toEqual({
      type: "urn:arctools:problem:operator-stage-mismatch",
      status: 409,
      title: "The requested stage does not match this bot.",
      error: "stage-mismatch",
    });
    expect(f.reads()).toBe(1);
    expect(f.setups()).toBe(0);
    const failed = yield* f.request("/ops/setup", body, authorization);
    expect(failed.status).toBe(503);
    expect(yield* json(failed)).toEqual({
      type: "urn:arctools:problem:operator-operation-failed",
      status: 503,
      title: "The operator operation could not be completed.",
      error: "operator-operation-failed",
    });
    expect(f.setups()).toBe(1);
  }),
);

test(
  "operator setup contention is explicitly retryable without hiding other failures",
  Effect.gen(function* () {
    const f = yield* fixture({ setupError: "busy" });

    const response = yield* f.request(
      "/ops/setup",
      encode({ stage: identity.stage }),
      { authorization: "Bearer operator" },
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("1");
    expect(response.headers.get("content-type")).toContain(
      "application/problem+json",
    );
    expect(yield* Effect.promise(() => response.json())).toEqual({
      type: "urn:arctools:problem:operator-busy",
      status: 503,
      title: "Another operator operation is in progress. Retry shortly.",
      error: "operator-busy",
    });
    expect(f.setups()).toBe(1);
  }),
);

test(
  "operator reports channel capacity conflicts as a distinct problem",
  Effect.gen(function* () {
    const f = yield* fixture({ setupError: "capacity" });

    const response = yield* f.request(
      "/ops/setup",
      encode({ stage: identity.stage }),
      { authorization: "Bearer operator" },
    );

    expect(response.status).toBe(409);
    expect(yield* json(response)).toEqual({
      type: "urn:arctools:problem:operator-capacity-exceeded",
      status: 409,
      title: "The channel capacity has been exceeded.",
      error: "channel-capacity-exceeded",
    });
  }),
);

test(
  "operator rejects unauthorized requests before reading the body",
  Effect.gen(function* () {
    const f = yield* fixture();
    let reads = 0;

    for (const path of ["/ops/setup", "/ops/status"]) {
      const response = yield* f.handle(
        new Request(`https://bot.invalid${path}`, {
          method: "POST",
          body: new ReadableStream<Uint8Array>(
            {
              pull(controller) {
                reads++;
                controller.error(new Error("must not read"));
              },
            },
            { highWaterMark: 0 },
          ),
        }),
      );

      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toContain(
        "application/problem+json",
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(yield* json(response)).toEqual({
        type: "urn:arctools:problem:operator-unauthorized",
        status: 401,
        title: "Operator authentication is required.",
        error: "unauthorized",
      });
    }

    expect(reads).toBe(0);
    expect(f.reads()).toBe(0);
    expect(f.setups()).toBe(0);
  }),
);

for (const delta of [-1, -20, 3000])
  test(
    `signed ingress preserves its original stamp with Tenant clock delta ${delta}`,
    Effect.gen(function* () {
      const tenant = yield* tenantFixture();
      const service = yield* tenant.construct();
      const clock = yield* Clock.Clock;

      const f = yield* fixture({
        tenants: {
          respondDiscord: (receipt) =>
            service
              .respondDiscord(receipt)
              .pipe(Effect.provideService(Clock.Clock, clock)),
        },
      });

      yield* TestClock.setTime(f.receivedAt + delta);
      const response = yield* f.discord(discordCommand(`clock-${delta}`));
      const reply = yield* json(response);

      if (delta < 3000) {
        expect(reply).toEqual(
          discordResponse("Sensors can be sold for 10 coins each"),
        );
        expect(tenant.snapshot().works[`clock-${delta}`]).toMatchObject({
          kind: "terminal",
          receivedAt: f.receivedAt,
          deadline: f.receivedAt + 3000,
        });
        expect(tenant.source.calls).toHaveLength(1);
      } else {
        expect(reply).toMatchObject({ data: { flags: 64 } });
        expect(Rec.values(tenant.snapshot().works)).toHaveLength(0);
        expect(tenant.source.calls).toHaveLength(0);
      }
    }).pipe(Effect.provide(TestClock.layer())),
  );

for (const transport of ["discord", "twitch"] as const)
  test(
    `cloud ${transport} future-signature control stays outside production skew after bounded transport`,
    Effect.scoped(
      Effect.gen(function* () {
        const sentAt = Math.floor(Date.now() / 1000) * 1000;
        const f = yield* fixture({ receivedAt: sentAt + 20000 });

        const response =
          transport === "discord"
            ? yield* f.discord(
                discordCommand("delayed-future"),
                negativeFutureStamp(sentAt),
              )
            : yield* f.twitch(
                twitchEvent("delayed-future"),
                negativeFutureStamp(sentAt),
              );

        expect(response.status).toBe(401);
        expect(f.admissions).toHaveLength(0);
        expect(f.reads()).toBe(0);
      }),
    ),
  );

const autocomplete = (command = "sell", query = "sen") => {
  const base = discordCommand("autocomplete", command, query || " ");

  return {
    ...base,
    type: 4,
    data: {
      ...base.data,
      options: Arr.map(base.data.options, (option) => ({
        ...option,
        value: query,
        focused: true,
      })),
    },
  };
};

test(
  "signed autocomplete reads the persisted catalog without source calls and observes reset",
  Effect.scoped(
    Effect.gen(function* () {
      const source = yield* cacheFixture();
      source.body({
        data: [{ name: "Sensors" }, { name: "Advanced Sensors" }],
        pagination: {
          page: 1,
          total: 2,
          totalPages: 1,
          hasNextPage: false,
        },
      });
      yield* source.cache.read({ resource: "items-catalog" });
      const f = yield* fixture({ suggestions: source.cache });

      expect(
        yield* json(yield* f.discord(autocomplete("sell", "sen"))),
      ).toEqual({
        type: 8,
        data: {
          choices: [
            { name: "Sensors", value: "Sensors" },
            { name: "Advanced Sensors", value: "Advanced Sensors" },
          ],
        },
      });
      expect(source.calls).toHaveLength(1);
      yield* source.cache.reset;
      expect(
        yield* json(yield* f.discord(autocomplete("sell", "sen"))),
      ).toEqual({
        type: 8,
        data: { choices: [] },
      });
      expect(source.calls).toHaveLength(1);
      expect(f.admissions).toEqual([]);
    }),
  ),
);

for (const [command, kind] of [
  ["sell", "items"],
  ["loot", "arcs"],
  ["event", "events-maps"],
] satisfies readonly (readonly [string, SuggestionKind])[]) {
  test(
    `signed autocomplete routes ${command} to ${kind} without tenant admission`,
    Effect.scoped(
      Effect.gen(function* () {
        const queries: unknown[] = [];

        const f = yield* fixture({
          suggestions: {
            suggest: (kind, query) =>
              Effect.sync(() => {
                queries.push({ kind, query });

                return [{ name: "Sensors", value: "sensors" }];
              }),
          },
        });

        const response = yield* f.discord(autocomplete(command, " sen "));
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(yield* json(response)).toEqual({
          type: 8,
          data: { choices: [{ name: "Sensors", value: "sensors" }] },
        });
        expect(queries).toEqual([{ kind, query: "sen" }]);
        expect(f.admissions).toEqual([]);
      }),
    ),
  );
}

test(
  "autocomplete blank, unavailable and defective caches return empty choices",
  Effect.scoped(
    Effect.gen(function* () {
      let queries = 0;

      const f = yield* fixture({
        suggestions: {
          suggest: () =>
            Effect.sync(() => {
              queries++;
            }).pipe(Effect.andThen(Effect.die("cache unavailable"))),
        },
      });

      for (const query of ["", "   ", "sensors"]) {
        expect(
          yield* json(yield* f.discord(autocomplete("sell", query))),
        ).toEqual({ type: 8, data: { choices: [] } });
      }

      expect(queries).toBe(1);
      expect(f.admissions).toEqual([]);
      const cold = yield* fixture();
      expect(yield* json(yield* cold.discord(autocomplete()))).toEqual({
        type: 8,
        data: { choices: [] },
      });
    }),
  ),
);

test(
  "autocomplete bounds choices and cache latency",
  Effect.scoped(
    Effect.gen(function* () {
      const f = yield* fixture({
        suggestions: {
          suggest: () =>
            Effect.succeed(
              Array.from({ length: 30 }, (_, index) => ({
                name: `Item ${index}`,
                value: String(index),
              })),
            ),
        },
      });

      const response = yield* json(yield* f.discord(autocomplete()));
      expect(response.data.choices).toHaveLength(25);

      const slow = yield* fixture({
        suggestions: { suggest: () => Effect.never },
      });

      expect(yield* json(yield* slow.discord(autocomplete()))).toEqual({
        type: 8,
        data: { choices: [] },
      });
      expect(slow.admissions).toEqual([]);
    }),
  ),
);

test(
  "autocomplete rejects wrong app, context, signature and malformed focused options before cache access",
  Effect.scoped(
    Effect.gen(function* () {
      let queries = 0;

      const f = yield* fixture({
        suggestions: {
          suggest: () =>
            Effect.sync(() => {
              queries++;

              return [];
            }),
        },
      });

      const base = autocomplete();

      for (const patch of [
        { context: 1 },
        { member: {} },
        { authorizing_integration_owners: { "0": "other" } },
        { data: { ...base.data, options: [] } },
        {
          data: {
            ...base.data,
            options: [...base.data.options, ...base.data.options],
          },
        },
        {
          data: {
            ...base.data,
            options: [{ type: 3, name: "wrong", value: "x", focused: true }],
          },
        },
        {
          data: {
            ...base.data,
            options: [{ type: 3, name: "item", value: 1, focused: true }],
          },
        },
      ]) {
        expect(yield* json(yield* f.discord({ ...base, ...patch }))).toEqual({
          type: 8,
          data: { choices: [] },
        });
      }

      expect(
        (yield* json(yield* f.discord({ ...base, application_id: "other" })))
          .data.flags,
      ).toBe(64);
      const body = encode(base);
      const headers = yield* signDiscord(body, f.receivedAt);
      expect(
        (yield* f.request("/interactions/discord", body, {
          ...headers,
          "x-signature-ed25519": Str.repeat(128)("0"),
        })).status,
      ).toBe(401);
      expect((yield* f.discord(base, f.receivedAt - 301000)).status).toBe(401);
      expect(queries).toBe(0);
      expect(f.admissions).toEqual([]);
    }),
  ),
);
