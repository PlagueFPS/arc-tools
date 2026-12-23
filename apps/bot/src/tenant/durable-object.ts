import * as Cloudflare from "@alchemy.run/cloudflare";
import { ArcData } from "@arctools/arc-data";
import { bindData } from "@arctools/arc-data/cloudflare";
import { TwitchAccount } from "@arctools/twitch/server";
import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Clock, Effect, Layer, Predicate, Schema } from "effect";

import { DiscordResponse } from "../presentation.js";
import { bindAccount } from "../twitch.js";
import {
  Admission,
  DiscordReceipt,
  TenantError,
  Tenants,
  TwitchReceipt,
} from "./contracts.js";
import {
  TenantBoundaryObserver,
  TenantDiagnostic,
  TenantTrace,
} from "./diagnostics.js";
import { tenantStorageLayer } from "./storage.js";
import { TenantService, tenantServiceLayer } from "./tenant.js";

export class TenantDO extends Cloudflare.DurableObject<TenantDO>()(
  "Tenant",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const dataClient = yield* bindData;
    const accountClient = yield* bindAccount;

    // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
    return Effect.gen(function* () {
      const data = yield* dataClient;
      const account = yield* accountClient;
      const runtime = yield* RuntimeContext;

      const activation = yield* secureRandomUUID;

      const tenant = yield* TenantService.pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This Durable Object is the composition root for its runtime services.
        Effect.provide(
          tenantServiceLayer({
            activation,
            launch: (effect) =>
              state
                .waitUntil(effect)
                .pipe(Effect.provideService(RuntimeContext, runtime)),
          }).pipe(Layer.provide(tenantStorageLayer(state.storage))),
        ),
        Effect.provideService(ArcData, data),
        Effect.provideService(TwitchAccount, account),
      );

      const reply = Effect.fnUntraced(function* <A>(
        input: TwitchReceipt | DiscordReceipt,
        effect: Effect.Effect<A, TenantError>,
      ) {
        let trace: TenantTrace = {
          phase: "uncommitted",
          code: "rpc-entry",
          admissionDeltaMs: (yield* Clock.currentTimeMillis) - input.receivedAt,
          cutoff:
            input.receivedAt +
            (Predicate.hasProperty(input, "guildId") ? 3000 : 10000),
          activation,
        };

        const value = yield* effect.pipe(
          Effect.match({
            onSuccess: (value) => ({ kind: "success", value }) as const,
            onFailure: (error) =>
              ({ kind: "failure", code: error.code }) as const,
          }),
          Effect.provideService(TenantDiagnostic, {
            admission: (value) => {
              trace = value;
            },
            decision: (phase, code) => {
              trace = { ...trace, phase, code };
            },
          }),
        );

        return { ...value, trace };
      });

      return {
        acceptTwitch: (receipt: TwitchReceipt) =>
          reply(receipt, tenant.acceptTwitch(receipt)),
        respondDiscord: (receipt: DiscordReceipt) =>
          reply(receipt, tenant.respondDiscord(receipt)),
        alarm: () => tenant.recover(),
      };
    });
  }),
) {}

export const bindTenants = Effect.gen(function* () {
  const objects = yield* TenantDO;

  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
  return Effect.gen(function* () {
    const runtime = yield* RuntimeContext;
    const observer = yield* TenantBoundaryObserver;

    const decode = Effect.fnUntraced(function* <A, I, E>(
      invoke: () => Effect.Effect<unknown, E, RuntimeContext>,
      schema: Schema.Codec<A, I>,
    ) {
      observer.lookup();
      const effect = invoke();
      observer.rpc();

      const raw = yield* effect.pipe(
        Effect.provideService(RuntimeContext, runtime),
        Effect.mapError(() => new TenantError({ code: "unavailable" })),
      );

      const response = yield* Schema.decodeUnknownEffect(
        Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("success"),
            value: schema,
            trace: TenantTrace,
          }),
          Schema.Struct({
            kind: Schema.Literal("failure"),
            code: TenantError.fields.code,
            trace: TenantTrace,
          }),
        ]),
      )(raw).pipe(
        Effect.mapError(() => new TenantError({ code: "unavailable" })),
      );

      observer.result(response.trace);

      if (response.kind === "failure")
        return yield* new TenantError({ code: response.code });

      return response.value;
    });

    return Tenants.of({
      acceptTwitch: (receipt) =>
        decode(
          () =>
            objects
              .getByName(`twitch:${receipt.broadcasterId}`)
              .acceptTwitch(receipt),
          Admission,
        ),
      respondDiscord: (receipt) =>
        decode(
          () =>
            objects
              .getByName(`discord:${receipt.guildId}`)
              .respondDiscord(receipt),
          DiscordResponse,
        ),
    });
  });
});
