import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  makeAccountClient,
  makeAccountRuntime,
  makeEnrollmentClient,
  AccountEndpoints,
  type AccountRuntimeConfig,
  providerLayer,
} from "@arctools/twitch/cloudflare";
import { TwitchAccount } from "@arctools/twitch/server";
import { cryptoLayer } from "@arctools/utils/crypto";
import { digest, providerTransport } from "@arctools/utils/http";
import { Effect, Layer, Option, Redacted, Schema } from "effect";

import { bindBotOrigin, oauthOrigin, runtimeConfig } from "./config.js";
import { TwitchOwner } from "./owner.js";

export class TwitchAccountDO extends Cloudflare.DurableObject<TwitchAccountDO>()(
  "TwitchAccount",
  Effect.gen(function* () {
    const configuration = yield* runtimeConfig.pipe(Effect.orDie);
    const origin = yield* bindBotOrigin.pipe(Effect.orDie);
    const configuredOAuthOrigin = yield* oauthOrigin.pipe(Effect.orDie);
    const endpoints = yield* Effect.serviceOption(AccountEndpoints);

    // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
    return Effect.gen(function* () {
      const webhookOrigin = yield* origin;

      const oauthOrigin = Option.getOrElse(
        configuredOAuthOrigin,
        () => webhookOrigin,
      );

      const webhookReady = true;

      const revision = yield* accountRevision({
        ...configuration,
        webhookOrigin,
        oauthOrigin,
        webhookReady,
      });

      return yield* makeAccountRuntime(
        {
          ...configuration,
          webhookOrigin,
          oauthOrigin,
          webhookReady,
          revision,
        },
        Option.isSome(endpoints) ? endpoints.value.resolve : undefined,
      );
    });
  }),
) {}

export const bindAccount = Effect.gen(function* () {
  const objects = yield* TwitchAccountDO;

  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
  return Effect.gen(function* () {
    const object = objects.getByName("environment");

    return yield* makeAccountClient(object);
  });
});

export const bindEnrollment = Effect.gen(function* () {
  const objects = yield* TwitchAccountDO;

  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
  return Effect.suspend(() =>
    makeEnrollmentClient(objects.getByName("environment")),
  );
});

export const bindOwner = Effect.gen(function* () {
  const { identity, ownerId, operatorSecret, ...secrets } =
    yield* runtimeConfig;

  const accounts = yield* bindAccount;
  const origin = yield* bindBotOrigin;
  const configuredOAuthOrigin = yield* oauthOrigin;
  const endpoints = yield* Effect.serviceOption(AccountEndpoints);

  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
  return Effect.gen(function* () {
    const webhookOrigin = yield* origin;

    const redirect = `${Option.getOrElse(
      configuredOAuthOrigin,
      () => webhookOrigin,
    )}/oauth/twitch/callback`;

    const provider = providerLayer(
      {
        clientId: identity.twitchClientId,
        clientSecret: secrets.twitchClientSecret,
        signingSecret: secrets.twitchSigningSecret,
        callback: `${webhookOrigin}/webhooks/twitch`,
        redirect,
      },
      Option.isSome(endpoints) ? yield* endpoints.value.resolve : undefined,
    ).pipe(Layer.provide(providerTransport));

    return yield* TwitchOwner.pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This Worker adapter is the composition root for its runtime services.
      Effect.provide(
        TwitchOwner.layer({
          ownerId,
          stage: identity.stage,
          clientId: identity.twitchClientId,
          clientSecret: secrets.twitchClientSecret,
          redirect,
          operator: yield* digest(Redacted.value(operatorSecret)),
        }).pipe(
          Layer.provide(provider),
          Layer.provide(Layer.succeed(TwitchAccount, yield* accounts)),
          Layer.provide(cryptoLayer),
        ),
      ),
    );
  });
});

export const accountRevision = Effect.fnUntraced(function* (
  config: Omit<AccountRuntimeConfig, "revision">,
) {
  return yield* digest(
    yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
      config.identity,
      config.webhookOrigin,
      config.oauthOrigin,
      config.webhookReady,
      Redacted.value(config.twitchClientSecret),
      Redacted.value(config.twitchSigningSecret),
    ]).pipe(Effect.orDie),
  );
});
