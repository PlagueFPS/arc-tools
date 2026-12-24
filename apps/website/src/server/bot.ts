import { makeRpcStub } from "@alchemy.run/cloudflare/Bridge";
import type { BotOperations } from "@arctools/bot-contracts";
import { websiteOrigin } from "@arctools/bot-contracts/origins";
import { AccountError } from "@arctools/twitch/server";
import { Effect } from "effect";

import { WebsiteUnavailable } from "./errors.js";

export const botClient = Effect.gen(function* () {
  const { env } = yield* Effect.tryPromise({
    try: (): Promise<Pick<typeof import("cloudflare:workers"), "env">> =>
      import("cloudflare:workers"),
    catch: () => new WebsiteUnavailable(),
  });

  if (!env.BOT) return yield* new WebsiteUnavailable();

  yield* Effect.try({
    try: () =>
      websiteOrigin(env.ARC_STAGE, env.ARC_WEBSITE_SELF, env.ARC_WEBSITE_URL),
    catch: () => new WebsiteUnavailable(),
  });

  return makeRpcStub<BotOperations>(env.BOT, { errors: [AccountError] });
});

export const canonicalWebsiteOrigin = Effect.gen(function* () {
  const { env } = yield* Effect.tryPromise({
    try: (): Promise<Pick<typeof import("cloudflare:workers"), "env">> =>
      import("cloudflare:workers"),
    catch: () => new WebsiteUnavailable(),
  });

  return yield* Effect.try({
    try: () =>
      websiteOrigin(env.ARC_STAGE, env.ARC_WEBSITE_SELF, env.ARC_WEBSITE_URL),
    catch: () => new WebsiteUnavailable(),
  });
});

/** Whether this visitor may ask again. Without the binding everyone may. */
export const chatAllowance = Effect.fnUntraced(function* (key: string) {
  const { env } = yield* Effect.tryPromise({
    try: (): Promise<Pick<typeof import("cloudflare:workers"), "env">> =>
      import("cloudflare:workers"),
    catch: () => new WebsiteUnavailable(),
  });

  const limit = env.CHAT_LIMIT;

  if (!limit) return true;

  return yield* Effect.tryPromise({
    try: () => limit.limit({ key }),
    catch: () => new WebsiteUnavailable(),
  }).pipe(Effect.map(({ success }) => success));
});
