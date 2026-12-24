/* oxlint-disable effecttsgo/schema-sync -- Fixture builders validate synchronously. */
/* oxlint-disable effecttsgo/strict-effect-provide -- Each isolated test is an entry point that owns its injected layer scope. */
import { describe, expect } from "bun:test";

import * as Test from "@alchemy.run/test/Bun";
import { TwitchProvider } from "@arctools/twitch/cloudflare";
import { OwnerView } from "@arctools/twitch/owner";
import {
  AccountError,
  type AccountStatus,
  BroadcasterId,
  TwitchAccount,
} from "@arctools/twitch/server";
import { cryptoLayer } from "@arctools/utils/crypto";
import {
  Array as Arr,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  String as Str,
} from "effect";
import { TestClock } from "effect/testing";

import {
  type OwnerConfig,
  ownerReport,
  ownerSessionMs,
  TwitchOwner,
} from "../../apps/bot/src/owner.js";
import { botOperations } from "../../apps/bot/src/rpc.js";
import { ownerHttp } from "../../apps/website/src/server/owner.js";

const { test } = Test.make({ providers: Layer.empty });

const site = "https://website.invalid";

const status: AccountStatus = {
  stage: "prod",
  revision: "private-revision",
  setup: "ready",
  credential: "valid",
  sender: { login: "bot_account", id: "100", authorized: true },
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

const authorizeBot = "https://id.twitch.tv/oauth2/authorize?state=setup";

const fixture = Effect.fnUntraced(function* (
  changes: Partial<OwnerConfig> = {},
) {
  const exchanges: string[] = [];
  const setups: string[] = [];

  const control = {
    user: { user_id: "42", login: "the_owner" },
    client: "client",
    exchanges,
    setups,
    allowed: true,
    failSetup: false,
  };

  const unused = () => Effect.die("unused");

  const account = TwitchAccount.of({
    dispatch: unused,
    completeOAuth: unused,
    observeSubscription: unused,
    status: Effect.succeed(status),
    setup: (operator) =>
      Effect.suspend(() => {
        control.setups.push(operator);

        return control.failSetup
          ? new AccountError({ code: "busy" })
          : Effect.succeed({
              status,
              authorizations: [
                {
                  login: "bot_account",
                  roles: ["sender" as const],
                  url: authorizeBot,
                },
              ],
            });
      }),
  });

  const provider = TwitchProvider.of({
    mint: Effect.die("unused"),
    users: unused,
    list: unused,
    create: unused,
    remove: unused,
    send: unused,
    exchange: (code) =>
      Effect.sync(() => {
        control.exchanges.push(code);

        return {
          access_token: "private-user-token",
          expires_in: 3600,
          token_type: "bearer" as const,
        };
      }),
    validate: () =>
      Effect.sync(() => ({
        client_id: control.client,
        expires_in: 3600,
        scopes: null,
        ...control.user,
      })),
  });

  const owner = yield* TwitchOwner.pipe(
    Effect.provide(
      TwitchOwner.layer({
        ownerId: Option.some("42"),
        stage: "prod",
        clientId: "client",
        clientSecret: Redacted.make("client-secret"),
        redirect: `${site}/oauth/twitch/callback`,
        operator: "operator-digest",
        ...changes,
      }).pipe(
        Layer.provide(Layer.succeed(TwitchProvider, provider)),
        Layer.provide(Layer.succeed(TwitchAccount, account)),
        Layer.provide(cryptoLayer),
      ),
    ),
  );

  const http = ownerHttp(
    Effect.succeed(
      botOperations({
        account: Effect.succeed(account),
        enrollment: Effect.die("The owner page never enrolls a channel"),
        owner: Effect.succeed(owner),
        operatorSecret: Redacted.make("operator"),
      }),
    ),
    Effect.succeed(site),
    () => Effect.sync(() => control.allowed),
  );

  const request = (
    path: string,
    cookie = "",
    init: { method?: string; headers?: Record<string, string> } = {},
  ) =>
    new Request(`${site}${path}`, {
      method: init.method ?? "GET",
      headers: { cookie, ...init.headers },
    });

  const cookies = (response: Response) =>
    Arr.map(
      response.headers.getSetCookie(),
      (cookie) => Str.split(cookie, ";")[0],
    );

  const signIn = Effect.gen(function* () {
    const begun = yield* http.begin(request("/oauth/twitch/owner"));
    const location = new URL(begun.headers.get("location") ?? "");
    const state = location.searchParams.get("state") ?? "";

    const finished = yield* http.callback(
      request(
        `/oauth/twitch/callback?state=${state}&code=twitch-code`,
        cookies(begun)[0],
      ),
    );

    return {
      begun,
      location,
      state,
      finished,
      session: cookies(finished)[1] ?? "",
    };
  });

  const read = (session: string) => http.status(request("/", session));

  return { control, http, request, cookies, signIn, read, owner };
});

const viewOf = (response: Response) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(OwnerView)),
  );

const post = (origin = site) => ({
  method: "POST",
  headers: { origin },
});

describe("owner sign-in", () => {
  test(
    "gives the owner a private session and shows the bot",
    Effect.gen(function* () {
      const f = yield* fixture();
      const { begun, location, finished, session } = yield* f.signIn;

      expect(begun.status).toBe(302);
      expect(location.origin).toBe("https://id.twitch.tv");
      expect(location.searchParams.get("scope")).toBe("");
      expect(location.searchParams.get("redirect_uri")).toBe(
        `${site}/oauth/twitch/callback`,
      );
      expect(begun.headers.get("set-cookie")).toMatch(
        /^__Host-arctools-owner-state=owner\.[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/,
      );

      expect(finished.status).toBe(303);
      expect(finished.headers.get("location")).toBe("/owner");
      expect(finished.headers.getSetCookie()[0]).toContain("Max-Age=0");
      expect(finished.headers.getSetCookie()[1]).toMatch(
        /^__Host-arctools-owner=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600$/,
      );
      expect(session).not.toContain("private-user-token");

      const response = yield* f.read(session);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = yield* Effect.promise(() => response.clone().text());
      expect(body).not.toContain("private-revision");
      expect(yield* viewOf(response)).toEqual({
        kind: "owner",
        login: "the_owner",
        bot: { login: "bot_account", state: "ready" },
        channels: [{ login: "streamer", state: "ready" }],
        authorizations: [],
      });
    }),
  );

  test(
    "tells anyone else only which account they used, and never repairs for them",
    Effect.gen(function* () {
      const f = yield* fixture();
      f.control.user = { user_id: "43", login: "someone_else" };
      const { session } = yield* f.signIn;

      const notOwner = {
        kind: "not-owner",
        login: "someone_else",
        id: "43",
      } as const;

      expect(yield* viewOf(yield* f.read(session))).toEqual(notOwner);
      expect(
        yield* viewOf(yield* f.http.repair(f.request("/", session, post()))),
      ).toEqual(notOwner);
      expect(f.control.setups).toEqual([]);

      const unset = yield* fixture({ ownerId: Option.none() });
      const signedIn = yield* unset.signIn;
      expect(yield* viewOf(yield* unset.read(signedIn.session))).toMatchObject({
        kind: "not-owner",
        id: "42",
      });
    }),
  );

  test(
    "refuses a callback this browser did not start",
    Effect.gen(function* () {
      const f = yield* fixture();
      const first = yield* f.http.begin(f.request("/oauth/twitch/owner"));
      const cookie = f.cookies(first)[0];
      const state = Str.split(cookie ?? "", "=")[1];
      const other = `owner.${Str.repeat(64)("a")}`;
      const path = "/oauth/twitch/callback?code=stolen";

      for (const [url, jar] of [
        [`${path}&state=${state}`, ""],
        [`${path}&state=${other}`, cookie],
        [`${path}&state=${state}&state=${other}`, cookie],
        [`${path}&state=${state}`, `${cookie}; ${cookie}`],
      ] as const) {
        const response = yield* f.http.callback(f.request(url, jar ?? ""));
        expect(response.status).toBe(400);
        expect(response.headers.getSetCookie()).toEqual([]);
      }

      expect(f.control.exchanges).toEqual([]);
    }),
  );

  test(
    "declining on Twitch returns to the page without a session",
    Effect.gen(function* () {
      const f = yield* fixture();
      const begun = yield* f.http.begin(f.request("/oauth/twitch/owner"));
      const cookie = f.cookies(begun)[0] ?? "";

      const response = yield* f.http.callback(
        f.request(
          `/oauth/twitch/callback?error=access_denied&state=${Str.split(cookie, "=")[1]}`,
          cookie,
        ),
      );

      expect(response.status).toBe(303);
      expect(f.cookies(response)).toEqual(["__Host-arctools-owner-state="]);
    }),
  );

  test(
    "refuses a token made for another application, and too many sign-ins",
    Effect.gen(function* () {
      const f = yield* fixture();
      f.control.client = "another-client";
      expect((yield* f.signIn).finished.status).toBe(400);

      f.control.allowed = false;

      const limited = yield* f.http.begin(
        f.request("/oauth/twitch/owner", "", {
          headers: { "cf-connecting-ip": "192.0.2.1" },
        }),
      );

      expect(limited.status).toBe(429);
    }),
  );
});

describe("owner sessions", () => {
  test(
    "an altered, foreign or missing session is signed out",
    Effect.gen(function* () {
      const f = yield* fixture();
      f.control.user = { user_id: "43", login: "someone_else" };
      const { session } = yield* f.signIn;
      const value = session.slice(session.indexOf("=") + 1);
      const [expiry, , , tag] = Str.split(value, ".");
      const cookie = (value: string) => `__Host-arctools-owner=${value}`;

      // Signed with other secrets, and for another stage.
      const foreign = yield* fixture({
        clientSecret: Redacted.make("another-secret"),
      });

      const staging = yield* fixture({ stage: "staging" });

      for (const jar of [
        "",
        cookie("garbage"),
        cookie(`${expiry}.42.the_owner.${tag}`),
        cookie(`${expiry}.42.the_owner.`),
        cookie(`${Number(expiry) + 1}.43.someone_else.${tag}`),
        (yield* foreign.signIn).session,
        (yield* staging.signIn).session,
        `${session}; ${session}`,
      ])
        expect((yield* f.read(jar)).status).toBe(401);
    }),
  );

  test(
    "a session ends after an hour",
    Effect.gen(function* () {
      const f = yield* fixture();
      const { session } = yield* f.signIn;
      yield* TestClock.adjust(ownerSessionMs - 1);
      expect((yield* f.read(session)).status).toBe(200);
      yield* TestClock.adjust(1);
      expect((yield* f.read(session)).status).toBe(401);
    }).pipe(Effect.provide(TestClock.layer())),
  );
});

describe("owner actions", () => {
  test(
    "repair runs setup and returns the access Twitch still needs",
    Effect.gen(function* () {
      const f = yield* fixture();
      const { session } = yield* f.signIn;
      const repaired = yield* f.http.repair(f.request("/", session, post()));

      expect(yield* viewOf(repaired)).toMatchObject({
        kind: "owner",
        authorizations: [
          { login: "bot_account", role: "bot", url: authorizeBot },
        ],
      });
      expect(f.control.setups).toEqual(["operator-digest"]);

      f.control.failSetup = true;
      expect(
        (yield* f.http.repair(f.request("/", session, post()))).status,
      ).toBe(503);
    }),
  );

  test(
    "only a POST from our own page can repair or sign out",
    Effect.gen(function* () {
      const f = yield* fixture();
      const { session } = yield* f.signIn;

      for (const action of [f.http.repair, f.http.signOut]) {
        expect((yield* action(f.request("/", session))).status).toBe(405);
        expect(
          (yield* action(f.request("/", session, { method: "POST" }))).status,
        ).toBe(403);
        expect(
          (yield* action(
            f.request("/", session, post("https://attacker.invalid")),
          )).status,
        ).toBe(403);
      }

      expect(f.control.setups).toEqual([]);
      const out = yield* f.http.signOut(f.request("/", session, post()));
      expect(out.status).toBe(204);
      expect(out.headers.get("set-cookie")).toMatch(
        /^__Host-arctools-owner=;.*Max-Age=0$/,
      );
    }),
  );
});

test(
  "the report explains each channel and the bot account",
  Effect.sync(() => {
    const channel = status.channels[0];

    if (!channel) throw new Error("fixture");

    const cases = [
      ["enabled", true, "ready"],
      ["missing", true, "connecting"],
      ["webhook_callback_verification_pending", true, "connecting"],
      ["obsolete", true, "repairing"],
      ["notification_failures_exceeded", true, "repairing"],
      ["enabled", false, "authorization-required"],
    ] as const;

    for (const [subscription, authorized, state] of cases)
      expect(
        ownerReport("me", {
          ...status,
          channels: [{ ...channel, subscription, authorized }],
        }),
      ).toMatchObject({ channels: [{ login: "streamer", state }] });

    const sender = { login: "bot_account", id: "100", authorized: false };
    expect(ownerReport("me", { ...status, sender })).toMatchObject({
      bot: { state: "authorization-required" },
      channels: [{ state: "waiting-for-bot" }],
    });
    expect(ownerReport("me", { ...status, sender: null })).toMatchObject({
      bot: { login: null, state: "setup-required" },
    });
    expect(
      ownerReport("me", { ...status, credential: "absent" }),
    ).toMatchObject({ bot: { state: "setup-required" } });
  }),
);
