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

/**
 * Whether this visitor may start another sign-in. Without the binding, or when
 * it fails, everyone may: the account still bounds how many can wait.
 */
export const enrollmentAllowed = Effect.fnUntraced(
  function* (visitor: string) {
    const { env } = yield* Effect.tryPromise({
      try: (): Promise<Pick<typeof import("cloudflare:workers"), "env">> =>
        import("cloudflare:workers"),
      catch: () => new WebsiteUnavailable(),
    });

    const limiter = env.ENROLLMENT_LIMIT;

    if (!limiter) return true;

    // Stages on one Cloudflare account share the counters, so the key names it.
    const { success } = yield* Effect.tryPromise({
      try: () => limiter.limit({ key: `${env.ARC_STAGE}:${visitor}` }),
      catch: () => new WebsiteUnavailable(),
    });

    return success;
  },
  (effect) => Effect.orElseSucceed(effect, () => true),
);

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
