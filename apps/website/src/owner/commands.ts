import { Effect, Layer, Match, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  type HttpClientResponse,
} from "effect/http";
import { Command } from "effect/ui";

import { ownerApi } from "../routes";
import { OwnerView, Reply } from "./domain";

const readReply = (response: HttpClientResponse.HttpClientResponse) =>
  Match.value(response.status).pipe(
    Match.when(200, () =>
      response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(OwnerView)),
        Effect.map((view) => Reply.Known({ view })),
      ),
    ),
    Match.whenOr(204, 401, () => Effect.succeed(Reply.Absent())),
    Match.orElse(() => Effect.succeed(Reply.Unavailable())),
  );

/** The session lives in an HttpOnly cookie, so requests stay same-origin and uncached. */
const request = (
  send: Effect.Effect<
    HttpClientResponse.HttpClientResponse,
    HttpClientError.HttpClientError
  >,
  timeout: "12 seconds" | "30 seconds" = "12 seconds",
) =>
  send.pipe(
    Effect.flatMap(readReply),
    Effect.timeout(timeout),
    Effect.orElseSucceed(() => Reply.Unavailable()),
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    }),
  );

export class CheckBot extends Command.Service<CheckBot>()("owner/CheckBot", {
  success: Reply,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return () => request(client.get(ownerApi.status));
    }),
  );
}

export class RepairBot extends Command.Service<RepairBot>()("owner/RepairBot", {
  success: Reply,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return () => request(client.post(ownerApi.repair), "30 seconds");
    }),
  );
}

export class SignOut extends Command.Service<SignOut>()("owner/SignOut", {
  success: Reply,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return () => request(client.post(ownerApi.signOut));
    }),
  );
}

export const OwnerCommands = Layer.mergeAll(
  CheckBot.layer,
  RepairBot.layer,
  SignOut.layer,
);
