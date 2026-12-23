import { Cause, Effect, Schema, Array as Arr } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { BotApi } from "../api.js";
import { IngressError, type IngressConfig } from "./authenticate.js";
import { discordHandler } from "./discord.js";
import { twitchHandler } from "./twitch.js";

export const ingressHandlers = (config: IngressConfig) =>
  HttpApiBuilder.group(BotApi, "ingress", (handlers) =>
    Effect.gen(function* () {
      const twitch = yield* twitchHandler(config);
      const discord = yield* discordHandler(config);

      const guarded = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterrupts(cause)) return Effect.interrupt;

            const errors = Arr.flatMap([...cause.reasons], (reason) =>
              Cause.isFailReason(reason) &&
              Schema.is(IngressError)(reason.error)
                ? [reason.error]
                : [],
            );

            const status = errors[0]?.status ?? 503;

            return Effect.logWarning("Ingress response failure").pipe(
              Effect.annotateLogs({
                phase: "ingress",
                code:
                  status === 503
                    ? Cause.hasDies(cause)
                      ? "infrastructure-defect"
                      : "infrastructure-failure"
                    : "invalid-request",
                status,
              }),
              Effect.as(HttpServerResponse.empty({ status })),
            );
          }),
        );

      return handlers
        .handleRaw("twitch", ({ request }) => guarded(twitch(request)))
        .handleRaw("discord", ({ request }) => guarded(discord(request)));
    }),
  );
