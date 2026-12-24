import { Schema } from "effect";

/** Ties a sign-in to the browser that started it. */
export const OwnerNonce = Schema.String.check(
  Schema.isPattern(/^owner\.[a-f0-9]{64}$/),
);

export const OwnerCode = Schema.NonEmptyString.check(Schema.isMaxLength(2048));

export const OwnerSession = Schema.String.check(
  Schema.isPattern(/^[0-9a-z_.]{1,256}$/),
);

const Login = Schema.NonEmptyString.check(Schema.isMaxLength(25));

export const OwnerChannel = Schema.Struct({
  login: Login,
  state: Schema.Literals([
    "ready",
    /** Set up correctly, but the bot account itself can't chat. */
    "waiting-for-bot",
    "connecting",
    "repairing",
    "authorization-required",
  ]),
});

export type OwnerChannel = typeof OwnerChannel.Type;

/**
 * What the owner page shows. Anyone may sign in with Twitch, so a visitor who
 * is not the owner learns only which account they used.
 */
export const OwnerView = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("not-owner"),
    login: Login,
    id: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("owner"),
    login: Login,
    bot: Schema.Struct({
      /** Unknown until the first setup looks the account up. */
      login: Schema.NullOr(Login),
      state: Schema.Literals([
        "ready",
        "authorization-required",
        "setup-required",
      ]),
    }),
    channels: Schema.Array(OwnerChannel),
    /** Accounts that must approve access on Twitch. Only a repair asks for these. */
    authorizations: Schema.Array(
      Schema.Struct({
        login: Login,
        role: Schema.Literals(["bot", "channel"]),
        url: Schema.String.check(
          Schema.isPattern(/^https:\/\/id\.twitch\.tv\/oauth2\/authorize\?/),
        ),
      }),
    ),
  }),
]);

export type OwnerView = typeof OwnerView.Type;
