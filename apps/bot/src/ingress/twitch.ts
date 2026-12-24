import { commandCatalog } from "@arctools/commands/catalog";
import {
  BroadcasterId,
  subscriptionBinding,
  bounded,
  TwitchAccount,
} from "@arctools/twitch/server";
import { digest } from "@arctools/utils/http";
import {
  pipe,
  Effect,
  Match,
  Schema,
  Option,
  Array as Arr,
  String as Str,
} from "effect";
import { Mac } from "effect/crypto";
import { type HttpServerRequest, HttpServerResponse } from "effect/http";

import { Invocation, Tenants, TwitchReceipt } from "../tenant/contracts.js";
import {
  decodeBody,
  IngressError,
  readBody,
  verifyTwitch,
  type IngressConfig,
} from "./authenticate.js";
import { ConfirmedSubscriptions } from "./confirmed-subscriptions.js";

const TwitchDeliveryType = Schema.Literals([
  "notification",
  "revocation",
  "webhook_callback_verification",
]);

export function parseTwitchCommand(
  text: string,
): Option.Option<typeof Invocation.Type> {
  if (!Str.startsWith("!")(text)) return Option.none();

  const [name, ...args] = pipe(text, Str.slice(1), Str.trim, Str.split(/\s+/));
  const input = Arr.join(args, " ");

  if (input.length > 256) return Option.none();

  return Option.fromNullishOr(name).pipe(
    Option.map(Str.toLowerCase),
    Option.flatMap((name) =>
      Arr.findFirst(commandCatalog, (entry) => entry.name === name),
    ),
    Option.map((command) => ({ command: command.name, input })),
  );
}

const Subscription = Schema.Struct({
  id: bounded(128),
  status: bounded(128),
  type: Schema.Literal("channel.chat.message"),
  version: Schema.Literal("1"),
  condition: Schema.Struct({
    broadcaster_user_id: BroadcasterId,
    user_id: bounded(64),
  }),
  transport: Schema.Struct({
    method: Schema.Literal("webhook"),
    callback: bounded(512),
  }),
});

const TwitchEnvelope = Schema.Struct({
  subscription: Subscription,
  challenge: Schema.optional(bounded(4096)),
  event: Schema.optional(
    Schema.Struct({
      broadcaster_user_id: BroadcasterId,
      broadcaster_user_login: bounded(25),
      chatter_user_id: bounded(64),
      message_id: bounded(128),
      message: Schema.Struct({
        text: Schema.String.check(Schema.isMaxLength(4096)),
      }),
    }),
  ),
});

/** Handles one EventSub delivery. Every request is verified before it is read. */
export const twitchHandler = Effect.fnUntraced(function* (
  config: IngressConfig,
) {
  const account = yield* TwitchAccount;
  const tenants = yield* Tenants;
  const mac = yield* Mac.Mac;
  const confirmed = yield* ConfirmedSubscriptions;

  return Effect.fnUntraced(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const bytes = yield* readBody(request);
    yield* verifyTwitch(
      request.headers,
      bytes,
      config.receivedAt,
      config.twitchSigningSecret,
    ).pipe(Effect.provideService(Mac.Mac, mac));
    const envelope = yield* decodeBody(bytes, TwitchEnvelope);
    const subscription = envelope.subscription;

    if (
      request.headers["twitch-eventsub-subscription-type"] !==
        subscription.type ||
      request.headers["twitch-eventsub-subscription-version"] !==
        subscription.version ||
      subscription.transport.callback !== config.callback
    )
      return yield* new IngressError({ status: 400 });

    const invocation = Option.fromNullishOr(envelope.event).pipe(
      Option.flatMap((event) => parseTwitchCommand(event.message.text)),
    );

    if (
      request.headers["twitch-eventsub-message-type"] === "notification" &&
      subscription.status === "enabled" &&
      envelope.event?.broadcaster_user_id ===
        subscription.condition.broadcaster_user_id &&
      Option.isNone(invocation) &&
      confirmed.isRecent(subscription.id, config.receivedAt)
    )
      return HttpServerResponse.empty({ status: 204 });

    const status = yield* account.status;
    const sender = status.sender;

    const channel = Arr.findFirst(
      status.channels,
      (channel) => channel.id === subscription.condition.broadcaster_user_id,
    );

    if (
      Option.isNone(channel) ||
      !sender ||
      sender.id !== subscription.condition.user_id
    )
      return yield* new IngressError({ status: 400 });

    const type = yield* Schema.decodeUnknownEffect(TwitchDeliveryType)(
      request.headers["twitch-eventsub-message-type"],
    ).pipe(Effect.mapError(() => new IngressError({ status: 400 })));

    const valid = Match.value(type).pipe(
      Match.when(
        "webhook_callback_verification",
        () =>
          !!envelope.challenge &&
          subscription.status === "webhook_callback_verification_pending",
      ),
      Match.when(
        "notification",
        () =>
          subscription.status === "enabled" &&
          !!envelope.event &&
          envelope.event.broadcaster_user_id === channel.value.id,
      ),
      Match.when("revocation", () =>
        [
          "authorization_revoked",
          "user_removed",
          "chat_user_banned",
          "notification_failures_exceeded",
          "version_removed",
        ].includes(subscription.status),
      ),
      Match.exhaustive,
    );

    if (!valid) return yield* new IngressError({ status: 400 });

    const source = yield* account.observeSubscription({
      id: subscription.id,
      broadcasterId: channel.value.id,
      broadcasterLogin: envelope.event?.broadcaster_user_login,
      senderId: sender.id,
      status:
        type === "webhook_callback_verification"
          ? "webhook_callback_verification_pending"
          : subscription.status,
      callback: config.callback,
      binding: yield* subscriptionBinding({
        callback: config.callback,
        clientId: config.identity.twitchClientId,
        signingSecret: config.twitchSigningSecret,
      }),
    });

    if (source && type === "notification")
      confirmed.remember(subscription.id, config.receivedAt);

    return yield* Match.value(type).pipe(
      Match.when("webhook_callback_verification", () =>
        Effect.succeed(
          HttpServerResponse.text(envelope.challenge ?? "", {
            headers: {
              "Content-Length": String(
                new TextEncoder().encode(envelope.challenge).byteLength,
              ),
            },
          }),
        ),
      ),
      Match.when("revocation", () =>
        Effect.succeed(HttpServerResponse.empty({ status: 204 })),
      ),
      Match.when("notification", () =>
        Effect.gen(function* () {
          if (!source) return HttpServerResponse.empty({ status: 204 });
          const event = envelope.event;

          if (!event) return yield* new IngressError({ status: 400 });

          if (
            config.identity.senderKind === "bot" &&
            event.chatter_user_id === sender.id
          )
            return HttpServerResponse.empty({ status: 204 });

          if (Option.isNone(invocation))
            return HttpServerResponse.empty({ status: 204 });

          const receipt = yield* Schema.decodeEffect(TwitchReceipt)({
            id: `twitch:${yield* digest(yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([channel.value.id, event.message_id]).pipe(Effect.orDie))}`,
            source,
            broadcasterId: channel.value.id,
            replyParentId: event.message_id,
            invocation: invocation.value,
            receivedAt: config.receivedAt,
            fingerprint: yield* digest(
              yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
                [
                  channel.value.id,
                  source,
                  event.message_id,
                  event.chatter_user_id,
                  invocation.value,
                ],
              ).pipe(Effect.orDie),
            ),
          }).pipe(Effect.mapError(() => new IngressError({ status: 400 })));

          // Twitch disables a subscription after enough failed deliveries. A
          // command the tenant refuses is not one: sending it again changes nothing.
          yield* tenants.acceptTwitch(receipt).pipe(
            Effect.catchIf(
              (error) => error.code !== "unavailable",
              (error) =>
                Effect.logWarning("Twitch command refused").pipe(
                  Effect.annotateLogs({ phase: "ingress", code: error.code }),
                ),
            ),
          );

          return HttpServerResponse.empty({ status: 204 });
        }),
      ),
      Match.exhaustive,
    );
  });
});
