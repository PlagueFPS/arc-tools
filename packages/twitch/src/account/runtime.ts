import { providerTransport } from "@arctools/utils/http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Context, Effect, Layer, Redacted } from "effect";

import { subscriptionBinding } from "../binding.js";
import { TwitchProvider, providerLayer } from "../provider.js";
import type { AccountIdentity } from "./config.js";
import { AccountRpc, accountRpcLayer } from "./rpc.js";

/** Replaces the Twitch addresses, so tests can run against a fake Twitch. */
export class AccountEndpoints extends Context.Service<
  AccountEndpoints,
  {
    readonly resolve: Effect.Effect<
      { readonly api: string; readonly oauth: string },
      never,
      RuntimeContext
    >;
  }
>()("@arctools/AccountEndpoints") {}

export interface AccountRuntimeConfig {
  readonly identity: AccountIdentity;
  readonly revision: string;
  readonly webhookOrigin: string;
  readonly oauthOrigin: string;
  readonly webhookReady: boolean;
  readonly twitchClientSecret: Redacted.Redacted<string>;
  readonly twitchSigningSecret: Redacted.Redacted<string>;
}

/** Builds the account object from its configuration, using the real Twitch provider. */
export const makeAccountRuntime = Effect.fnUntraced(function* (
  config: AccountRuntimeConfig,
  endpoints?: typeof AccountEndpoints.Service.resolve,
) {
  const callback = `${config.webhookOrigin}/webhooks/twitch`;
  const redirect = `${config.oauthOrigin}/oauth/twitch/callback`;

  const binding = yield* subscriptionBinding({
    callback,
    clientId: config.identity.twitchClientId,
    signingSecret: config.twitchSigningSecret,
  });

  const provider = yield* TwitchProvider.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This Worker or Durable Object adapter is the composition root for its runtime services.
    Effect.provide(
      providerLayer(
        {
          clientId: config.identity.twitchClientId,
          clientSecret: config.twitchClientSecret,
          signingSecret: config.twitchSigningSecret,
          callback,
          redirect,
        },
        endpoints === undefined ? undefined : yield* endpoints,
      ).pipe(Layer.provide(providerTransport)),
    ),
  );

  return yield* AccountRpc.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This Worker or Durable Object adapter is the composition root for its runtime services.
    Effect.provide(
      accountRpcLayer(
        { ...config, callback, redirect, subscriptionBinding: binding },
        provider,
      ),
    ),
  );
});
