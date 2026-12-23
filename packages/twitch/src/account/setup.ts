import { randomUUID as secureRandomUUID, digest } from "@arctools/utils/http";
import { Clock, Effect, Schema, Array as Arr } from "effect";

import {
  AccountError,
  InstallationId,
  type SetupResult,
} from "../contracts.js";
import { BroadcasterId } from "../schemas.js";
import { granted } from "./channels.js";
import {
  senderScopes,
  broadcasterScopes,
  CallbackUrl,
  OAuthRedirectUrl,
} from "./config.js";
import type { AccountContext } from "./context.js";
import type { AppCredentials } from "./credentials.js";
import type { Reconcile } from "./reconcile.js";
import {
  type AccountState,
  desiredChannels,
  policy,
  reclaim,
} from "./state.js";
import type { AccountStatusEffect } from "./status.js";

/**
 * The operator's setup: resolves the configured logins, returns the Twitch
 * authorizations still needed, and creates subscriptions once none are.
 */
export const setupOperation = (
  { config, store, provider, rules }: AccountContext,
  { appToken, invalidate }: AppCredentials,
  status: AccountStatusEffect,
  reconcile: Reconcile,
) => {
  const { current, decideChannel, ownsSetup } = rules;

  return Effect.fn("TwitchAccount.setup")(function* (
    operator: string,
  ): Effect.fn.Return<SetupResult, AccountError> {
    if (
      config.identity.channelLogins.length > policy.maxChannels ||
      !Schema.is(CallbackUrl)(config.callback) ||
      !Schema.is(OAuthRedirectUrl)(config.redirect)
    )
      return yield* new AccountError({ code: "configuration" });
    const now = yield* Clock.currentTimeMillis;
    const owner = yield* secureRandomUUID;

    const claimed = yield* store.update((state) => {
      reclaim(state, now);

      if (!current(state) || (state.setupLease && state.setupLease.until > now))
        return null;
      state.setupLease = {
        owner,
        until: now + policy.setupLeaseMs,
        revision: config.revision,
        generation: state.authGeneration,
      };

      return state.setupLease;
    });

    if (!claimed) return yield* new AccountError({ code: "busy" });
    const generation = claimed.generation;

    const run = Effect.fnUntraced(function* () {
      const session = yield* appToken();

      const authenticated = Effect.fnUntraced(function* <A>(
        operation: Effect.Effect<A, AccountError>,
      ) {
        return yield* operation.pipe(
          Effect.tapError((error) =>
            error.code === "client"
              ? invalidate(session.generation)
              : Effect.void,
          ),
        );
      });

      const logins = Arr.dedupe([
        config.identity.senderLogin,
        ...config.identity.channelLogins,
      ]);

      const users = yield* authenticated(provider.users(session.token, logins));

      const sender = yield* Arr.findFirst(
        users,
        (user) => user.login === config.identity.senderLogin,
      ).pipe((value) =>
        Effect.fromOption(value, () => new AccountError({ code: "identity" })),
      );

      const resolved = yield* Effect.forEach(
        config.identity.channelLogins,
        (login) =>
          Arr.findFirst(users, (user) => user.login === login).pipe(
            (value) =>
              Effect.fromOption(
                value,
                () => new AccountError({ code: "identity" }),
              ),
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.Struct({ login: Schema.String, id: BroadcasterId }),
              ),
            ),
            Effect.mapError(() => new AccountError({ code: "identity" })),
          ),
      );

      const resolvedAt = yield* Clock.currentTimeMillis;

      const accepted = yield* store.update((state) => {
        if (!ownsSetup(state, owner, generation, resolvedAt)) return "stale";

        if (
          desiredChannels(
            {
              channels: resolved,
              publicMembers: state.publicMembers,
              lifecycle: state.lifecycle,
            },
            config.identity.senderKind,
          ).length > policy.maxChannels
        )
          return "capacity";
        state.sender = sender;
        state.channels = Arr.filter(
          resolved,
          (channel) => !!(state.lifecycle[channel.id]?.kind !== "removed"),
        );

        for (const channel of resolved)
          if (!state.lifecycle[channel.id])
            state.lifecycle[channel.id] = {
              kind: "installed",
              // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The atomic state-update callback allocates a fresh secure ID synchronously for each new installation.
              id: InstallationId.make(crypto.randomUUID()),
              negative: null,
              sequence: 0,
              version: 0,
              recovery:
                granted(state, sender.id, senderScopes) &&
                granted(state, channel.id, broadcasterScopes)
                  ? { due: resolvedAt + 1, stage: 0 }
                  : null,
              create: null,
            };

        return "accepted";
      });

      if (accepted !== "accepted")
        return yield* new AccountError({ code: accepted });
      const authorizations: SetupResult["authorizations"][number][] = [];
      const states: AccountState["oauth"][number][] = [];

      for (const user of users) {
        const roles: ("sender" | "broadcaster")[] = [];
        const scopes: string[] = [];

        if (user.id === sender.id) {
          roles.push("sender");
          scopes.push(...senderScopes);
        }

        if (Arr.some(resolved, (channel) => !!(channel.id === user.id))) {
          roles.push("broadcaster");
          scopes.push(...broadcasterScopes);
        }

        if (roles.length === 0) continue;

        const needed = yield* store.update(
          (state) => !granted(state, user.id, scopes),
        );

        if (!needed) continue;
        const nonce = `${yield* secureRandomUUID}${yield* secureRandomUUID}`;
        const hash = yield* digest(nonce);
        states.push({
          digest: hash,
          operator,
          revision: config.revision,
          generation,
          removalSequence: yield* store.update(
            (state) => state.lifecycle[user.id]?.sequence ?? 0,
          ),
          userId: user.id,
          login: user.login,
          roles,
          scopes,
          expiresAt: now + policy.oauthMs,
        });

        const params = new URLSearchParams({
          client_id: config.identity.twitchClientId,
          redirect_uri: config.redirect,
          response_type: "code",
          scope: Arr.join(scopes, " "),
          state: nonce,
          force_verify: "true",
        });

        authorizations.push({
          login: user.login,
          roles,
          url: `https://id.twitch.tv/oauth2/authorize?${params}`,
        });
      }

      const allocatedAt = yield* Clock.currentTimeMillis;

      const stored = yield* store.update((state) => {
        if (!ownsSetup(state, owner, generation, allocatedAt)) return "stale";
        reclaim(state, allocatedAt);

        state.oauth = Arr.filter(
          state.oauth,
          (entry) => !granted(state, entry.userId, entry.scopes),
        );

        const retained =
          state.oauth.length + states.length <= policy.maxOAuth
            ? state.oauth
            : Arr.filter(
                state.oauth,
                (entry) =>
                  !!(
                    entry.operator === operator &&
                    entry.revision === config.revision &&
                    entry.generation === generation &&
                    !granted(state, entry.userId, entry.scopes) &&
                    !Arr.some(
                      states,
                      (next) => !!(next.userId === entry.userId),
                    )
                  ),
              );

        if (retained.length + states.length > policy.maxOAuth)
          return "capacity";
        state.oauth = [...retained, ...states];

        return "stored";
      });

      if (stored !== "stored") return yield* new AccountError({ code: stored });

      if (authorizations.length === 0 && config.webhookReady) {
        yield* authenticated(
          reconcile(
            owner,
            session.token,
            sender.id,
            yield* store.update((state) =>
              Arr.map(
                Arr.filter(
                  desiredChannels(state, config.identity.senderKind),
                  (channel) => {
                    const decision = decideChannel(state, channel.id);

                    return (
                      decision.kind === "pending" ||
                      decision.kind === "ready" ||
                      (decision.kind === "repair-required" &&
                        granted(state, channel.id, broadcasterScopes))
                    );
                  },
                ),
                (channel) => channel.id,
              ),
            ),
            generation,
          ),
        );
      }

      return { status: yield* status, authorizations };
    });

    return yield* run().pipe(
      Effect.ensuring(
        store.update((state) => {
          if (current(state) && state.setupLease?.owner === owner)
            state.setupLease = null;
        }),
      ),
    );
  });
};
