import { TwitchProvider } from "@arctools/twitch/cloudflare";
import type { OwnerChannel, OwnerView } from "@arctools/twitch/owner";
import {
  AccountError,
  type AccountStatus,
  type SetupResult,
  TwitchAccount,
} from "@arctools/twitch/server";
import {
  Array as Arr,
  Clock,
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
} from "effect";
import { Mac } from "effect/crypto";
import { Hex } from "effect/encoding";

export const ownerSessionMs = 3_600_000;

/** `expiry.id.login`, as signed into a session. */
const Identity = Schema.TemplateLiteralParser([
  Schema.FiniteFromString,
  ".",
  Schema.String.check(Schema.isPattern(/^[0-9]{1,64}$/)),
  ".",
  Schema.String.check(Schema.isPattern(/^[a-z0-9_]{1,25}$/)),
]);

export interface OwnerConfig {
  /** The Twitch user who may open the owner page. Nobody may without one. */
  readonly ownerId: Option.Option<string>;
  readonly stage: string;
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
  readonly redirect: string;
}

const botState = (status: AccountStatus) => {
  if (status.sender && !status.sender.authorized)
    return "authorization-required";

  return status.sender && status.credential !== "absent"
    ? "ready"
    : "setup-required";
};

const channelState = (
  channel: AccountStatus["channels"][number],
  isBotReady: boolean,
): OwnerChannel["state"] => {
  if (!channel.authorized) return "authorization-required";

  return Match.value(channel.subscription).pipe(
    Match.when("enabled", () =>
      isBotReady ? ("ready" as const) : ("waiting-for-bot" as const),
    ),
    Match.whenOr(
      "missing",
      "webhook_callback_verification_pending",
      () => "connecting" as const,
    ),
    Match.orElse(() => "repairing" as const),
  );
};

export const ownerReport = (
  login: string,
  status: AccountStatus,
  authorizations: SetupResult["authorizations"] = [],
): OwnerView => {
  const bot = botState(status);

  return {
    kind: "owner",
    login,
    bot: { login: status.sender?.login ?? null, state: bot },
    channels: Arr.map(status.channels, (channel) => ({
      login: channel.login,
      state: channelState(channel, bot === "ready"),
    })),
    authorizations: Arr.map(authorizations, (authorization) => ({
      login: authorization.login,
      role: authorization.roles.includes("sender") ? "bot" : "channel",
      url: authorization.url,
    })),
  };
};

/**
 * Lets the owner manage the bot from the website. Twitch says who signed in,
 * and a session is that answer signed with a key only Bot has, so nothing is
 * stored. Each request compares the session with the configured owner again.
 */
export class TwitchOwner extends Context.Service<
  TwitchOwner,
  {
    /** The Twitch page to sign in on. The website ties `state` to the browser. */
    readonly authorizeUrl: (state: string) => string;
    /** Exchanges Twitch's code for a session. */
    readonly signIn: (code: string) => Effect.Effect<string, AccountError>;
    readonly status: (
      session: string,
    ) => Effect.Effect<OwnerView, AccountError>;
    readonly repair: (
      session: string,
    ) => Effect.Effect<OwnerView, AccountError>;
  }
>()("@arctools/TwitchOwner") {
  static readonly layer = (config: OwnerConfig) =>
    Layer.effect(
      TwitchOwner,
      Effect.gen(function* () {
        const provider = yield* TwitchProvider;
        const account = yield* TwitchAccount;
        const mac = yield* Mac.Mac;

        const key = yield* Mac.key(
          Mac.hmacSha256,
          new TextEncoder().encode(Redacted.value(config.clientSecret)),
        ).pipe(Effect.orDie);

        const signed = (identity: string) =>
          new TextEncoder().encode(
            `arctools-owner-session:v1:${config.stage}:${identity}`,
          );

        const invalid = new AccountError({ code: "state" });

        const verify = Effect.fnUntraced(function* (session: string) {
          const separator = session.lastIndexOf(".");
          const identity = session.slice(0, separator);

          const tag = yield* Effect.fromResult(
            Hex.decode(session.slice(separator + 1)),
          ).pipe(Effect.mapError(() => invalid));

          if (
            !(yield* mac
              .verify(key, tag, signed(identity))
              .pipe(Effect.orElseSucceed(() => false)))
          )
            return yield* invalid;

          const [expiresAt, , id, , login] = yield* Schema.decodeUnknownEffect(
            Identity,
          )(identity).pipe(Effect.mapError(() => invalid));

          if ((yield* Clock.currentTimeMillis) >= expiresAt)
            return yield* invalid;

          return { id, login };
        });

        const asOwner = Effect.fnUntraced(function* (
          session: string,
          report: (
            login: string,
            id: string,
          ) => Effect.Effect<OwnerView, AccountError>,
        ): Effect.fn.Return<OwnerView, AccountError> {
          const { id, login } = yield* verify(session);

          if (!Option.contains(config.ownerId, id))
            return { kind: "not-owner", login, id };

          return yield* report(login, id);
        });

        return TwitchOwner.of({
          authorizeUrl: (state) =>
            `https://id.twitch.tv/oauth2/authorize?${new URLSearchParams({
              client_id: config.clientId,
              redirect_uri: config.redirect,
              response_type: "code",
              scope: "",
              state,
              // Lets the owner switch away from the bot's Twitch account.
              force_verify: "true",
            })}`,
          signIn: Effect.fnUntraced(function* (code) {
            const token = yield* provider.exchange(code);
            const grant = yield* provider.validate(token.access_token);

            if (grant.client_id !== config.clientId)
              return yield* new AccountError({ code: "client" });
            const expiresAt = (yield* Clock.currentTimeMillis) + ownerSessionMs;

            const identity = yield* Schema.encodeEffect(Identity)([
              expiresAt,
              ".",
              grant.user_id ?? "",
              ".",
              grant.login ?? "",
            ]).pipe(
              Effect.mapError(() => new AccountError({ code: "identity" })),
            );

            const tag = yield* mac
              .sign(key, signed(identity))
              .pipe(Effect.orDie);

            return `${identity}.${Hex.encode(tag)}`;
          }),
          status: (session) =>
            asOwner(session, (login) =>
              Effect.map(account.status, (status) =>
                ownerReport(login, status),
              ),
            ),
          repair: (session) =>
            asOwner(session, (login, id) =>
              Effect.map(
                // Only this owner can finish the authorizations it returns.
                account.setup(id),
                ({ status, authorizations }) =>
                  ownerReport(login, status, authorizations),
              ),
            ),
        });
      }),
    );
}
