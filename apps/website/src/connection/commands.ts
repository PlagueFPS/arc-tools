import { Effect, Layer, Match, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  type HttpClientResponse,
} from "effect/http";
import { Command } from "effect/ui";

import { enrollmentPath } from "../routes";
import { EnrollmentStatus, Reply } from "./domain";

const readReply = (response: HttpClientResponse.HttpClientResponse) =>
  Match.value(response.status).pipe(
    Match.when(200, () =>
      response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(EnrollmentStatus)),
        Effect.map((status) => Reply.Known({ status })),
      ),
    ),
    Match.when(401, () => Effect.succeed(Reply.Absent())),
    Match.orElse(() => Effect.succeed(Reply.Unavailable())),
  );

/**
 * Sends one enrollment request. The session lives in an HttpOnly cookie, so the
 * request stays same-origin, is never cached and never follows a redirect.
 */
const request = (
  send: Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >,
) =>
  send.pipe(
    Effect.flatMap(readReply),
    Effect.timeout("12 seconds"),
    Effect.orElseSucceed(() => Reply.Unavailable()),
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    }),
  );

export class CheckEnrollment extends Command.Service<CheckEnrollment>()(
  "connection/CheckEnrollment",
  { success: Reply, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return () => request(client.get(`${enrollmentPath}/status`));
    }),
  );
}

export class LeaveChannel extends Command.Service<LeaveChannel>()(
  "connection/LeaveChannel",
  { success: Reply, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return () =>
        request(client.post(`${enrollmentPath}/leave`)).pipe(
          // Any other status means Twitch has not confirmed that we left.
          Effect.map((reply) =>
            Reply.guards.Known(reply) && reply.status.kind !== "left"
              ? Reply.Unavailable()
              : reply,
          ),
        );
    }),
  );
}

export const ConnectionCommands = Layer.mergeAll(
  CheckEnrollment.layer,
  LeaveChannel.layer,
);
