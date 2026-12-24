import { expect } from "bun:test";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as Alchemy from "alchemy";
import { localState } from "alchemy/State";
import { Effect } from "effect";

import { websiteBuild } from "../../stacks/website.js";

const port = 3977;

const url = `http://localhost:${port}`;

const providers = Cloudflare.providers();

const state = localState();

/** The real site without its Bot binding, as it runs under `dev:local`. */
const Stack = Alchemy.Stack(
  "arc-tools-website-test",
  { providers, state },
  Cloudflare.Website.EffectUI("Website", {
    ...websiteBuild(true),
    dev: { port, strictPort: true },
    env: {
      VITE_DISCORD_INSTALL_URL: "https://discord.invalid/install",
      ARC_WEBSITE_URL: url,
      ARC_WEBSITE_SELF: url,
      ARC_STAGE: "test-website",
    },
  }).pipe(Effect.asVoid),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state,
  dev: true,
  stage: "test-website",
  profile: "local-tests",
});

export const website = beforeAll(deploy(Stack), { timeout: 60_000 });

afterAll(destroy(Stack), { timeout: 30_000 });

const request = (path: string, init?: RequestInit) =>
  Effect.promise(() => fetch(`${url}${path}`, { redirect: "manual", ...init }));

test(
  "pages render on the server",
  Effect.gen(function* () {
    const home = yield* request("/");
    const html = yield* Effect.promise(() => home.text());

    expect(home.status).toBe(200);
    expect(html).toMatch(/<title[^>]*>[^<]+<\/title>/);
    expect(html).toMatch(/<h1[^>]*>/);
    expect(html).not.toContain("<!--app-html-->");
    expect((yield* request("/connect")).status).toBe(200);
  }),
);

test(
  "routing redirects trailing slashes and rejects unknown pages and methods",
  Effect.gen(function* () {
    const slash = yield* request("/connect/");

    expect(slash.status).toBe(301);
    expect(new URL(slash.headers.get("location") ?? "", url).pathname).toBe(
      "/connect",
    );
    expect((yield* request("/missing")).status).toBe(404);
    expect((yield* request("/", { method: "POST" })).status).toBe(405);
  }),
);

test(
  "enrollment routes run in the Worker and fail closed without the Bot",
  Effect.gen(function* () {
    const head = yield* request("/oauth/twitch/enroll", { method: "HEAD" });

    expect(head.status).toBe(405);
    expect(head.headers.get("cache-control")).toContain("no-store");
    expect((yield* request("/oauth/twitch/enroll")).status).toBe(503);
    expect((yield* request("/oauth/twitch/enroll/status")).status).toBe(401);
  }),
);

test(
  "the chat reads its question in the Worker and is a 503 without the Bot",
  Effect.gen(function* () {
    const answer = "/chat/answer?command=find&input=sensors";

    expect((yield* request(answer)).status).toBe(503);
    expect((yield* request("/chat/names?kind=items&query=ba")).status).toBe(
      503,
    );
    expect((yield* request("/chat/answer?command=drop")).status).toBe(400);
    expect((yield* request(answer, { method: "POST" })).status).toBe(405);
    expect((yield* request(answer, { method: "HEAD" })).status).toBe(405);
  }),
);
