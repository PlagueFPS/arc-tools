import * as Cloudflare from "@alchemy.run/cloudflare";
import type { InferEnv } from "@alchemy.run/cloudflare/Bridge";
import { guildInstallUrl } from "@arctools/discord/install";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Stage } from "alchemy/Stage";
import { Config, Effect } from "effect";

import { configuredWebsiteOrigin } from "../apps/bot/src/config.js";
import { Bot } from "../apps/bot/src/worker.js";

export const Website = Effect.gen(function* () {
  const bot = yield* Bot;
  const stage = yield* Stage;
  const { dev } = yield* AlchemyContext;

  const discordInstallUrl = yield* guildInstallUrl({
    applicationId: yield* Config.NonEmptyString("DISCORD_APPLICATION_ID"),
  }).pipe(Effect.orDie);

  return yield* Cloudflare.Website.EffectUI("Website", {
    name: `arc-tools-website-${stage}`,
    rootDir: "apps/website",
    workersDev: true,
    dev: { port: 3000, strictPort: true },
    assets: {
      // A deployed `index.html` is the prerendered home page. In development it
      // is the empty template, so "/" has to reach the Worker instead.
      htmlHandling: dev ? "none" : "drop-trailing-slash",
      notFoundHandling: "none",
    },
    env: {
      BOT: bot,
      VITE_DISCORD_INSTALL_URL: discordInstallUrl,
      ARC_WEBSITE_URL: configuredWebsiteOrigin,
      ARC_WEBSITE_SELF: Cloudflare.Worker.URL,
      ARC_STAGE: Config.NonEmptyString("ARC_STAGE"),
    },
  });
});

export type WebsiteEnv = InferEnv<typeof Website>;
