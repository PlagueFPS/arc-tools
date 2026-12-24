/* oxlint-disable effecttsgo/global-console -- This host boundary writes native CLI output. */
/* oxlint-disable effecttsgo/schema-sync -- The host adapter validates its arguments synchronously. */
import { parseArgs } from "node:util";

import { TwitchHealth } from "@arctools/twitch/server";
import {
  decodeBody,
  providerTransport,
  readJson,
  request,
} from "@arctools/utils/http";
import { Console, Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/**
 * Reports whether Twitch works after a release. The deployment is already live
 * and a channel can lose Twitch for reasons a release did not cause, so a
 * problem is a GitHub warning and never fails the run.
 */
const Health = Schema.Struct({
  revision: Schema.String,
  twitch: TwitchHealth,
});

const describe = {
  "needs-attention":
    "The bot account or at least one channel is not ready to chat. Check the operator status.",
  unavailable:
    "The Twitch account did not answer. Check the Worker logs in Cloudflare.",
};

const { values } = parseArgs({
  options: {
    endpoint: { type: "string" },
    revision: { type: "string" },
    attempts: { type: "string", default: "30" },
  },
});

const endpoint = new URL(values.endpoint ?? "");

const revision = Schema.decodeUnknownSync(Schema.NonEmptyString)(
  values.revision,
);

const attempts = Schema.decodeSync(Schema.FiniteFromString)(values.attempts);

await Effect.runPromise(
  Effect.gen(function* () {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatus((status) => status === 200),
    );

    const read = request(
      client,
      HttpClientRequest.get(`${endpoint.origin}/health`),
      (response) => Effect.flatMap(readJson(response), decodeBody(Health)),
    ).pipe(
      Effect.map((health) =>
        health.revision === revision ? health.twitch : null,
      ),
      Effect.orElseSucceed(() => null),
    );

    // Subscriptions can take a moment to settle after the account restarts.
    const twitch = yield* read.pipe(
      Effect.repeat({
        until: (value) => value === "ready",
        schedule: Schedule.spaced("2 seconds").pipe(
          Schedule.upTo({ times: attempts - 1 }),
        ),
      }),
    );

    yield* Console.info(
      twitch === "ready"
        ? "Twitch is ready."
        : `::warning title=Twitch needs a look::${
            twitch === null
              ? "The released version did not report Twitch health."
              : describe[twitch]
          }`,
    );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This CLI entry point owns the composed layer scope.
  }).pipe(Effect.provide(providerTransport)),
);
