import {
  type AccountError,
  type AccountStatus,
  TwitchHealth,
} from "@arctools/twitch/server";
import { Clock, Context, Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { BotApi } from "./api.js";

const reuseMs = 10_000;

const timeoutMs = 2_000;

/**
 * Reduces the operator's Twitch status to one word that is safe to publish.
 * It names no channel. The app credential isn't checked while it waits for its
 * regular validation, because that happens whenever the account restarts.
 */
export const summarizeTwitch = (status: AccountStatus): TwitchHealth =>
  status.setup === "ready" &&
  status.sender?.authorized === true &&
  status.credential !== "absent"
    ? "ready"
    : "needs-attention";

/**
 * Reads Twitch health for the public health endpoint. Anyone can call that
 * endpoint and every channel shares one account object, so an isolate reuses
 * an answer for ten seconds. A slow or failing account answers `unavailable`
 * instead of failing the health check.
 */
export class TwitchHealthCheck extends Context.Service<
  TwitchHealthCheck,
  {
    readonly read: (
      status: Effect.Effect<AccountStatus, AccountError>,
    ) => Effect.Effect<TwitchHealth>;
  }
>()("@arctools/TwitchHealthCheck") {
  static readonly layer = Layer.effect(
    TwitchHealthCheck,
    Effect.sync(() => {
      let last: {
        readonly value: TwitchHealth;
        readonly until: number;
      } | null = null;

      return TwitchHealthCheck.of({
        read: Effect.fnUntraced(function* (status) {
          const now = yield* Clock.currentTimeMillis;

          if (last && now < last.until) return last.value;

          const value = yield* status.pipe(
            Effect.timeout(timeoutMs),
            Effect.map(summarizeTwitch),
            Effect.catchCause((cause) =>
              Effect.logWarning("Twitch health could not be read", cause).pipe(
                Effect.as(TwitchHealth.make("unavailable")),
              ),
            ),
          );

          last = { value, until: now + reuseMs };

          return value;
        }),
      });
    }),
  );
}

export const healthHandlers = (
  release: {
    readonly stage: string;
    readonly revision: string;
    readonly manifestHash: string;
  },
  twitch: Effect.Effect<TwitchHealth>,
) =>
  HttpApiBuilder.group(BotApi, "health", (handlers) =>
    handlers.handle("health", () =>
      Effect.map(twitch, (twitch) => ({
        status: "ready" as const,
        ...release,
        twitch,
      })),
    ),
  );
