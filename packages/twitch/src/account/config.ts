import { Schema } from "effect";

export const senderScopes = ["user:read:chat", "user:write:chat", "user:bot"];

export const broadcasterScopes = ["channel:bot"];

export interface AccountIdentity {
  readonly senderKind: "bot" | "personal" | "synthetic";
  readonly stage: string;
  readonly twitchClientId: string;
  readonly senderLogin: string;
  readonly channelLogins: readonly string[];
}

export interface AccountConfig {
  readonly identity: AccountIdentity;
  readonly revision: string;
  readonly callback: string;
  readonly redirect: string;
  readonly webhookReady: boolean;
  readonly subscriptionBinding: string;
}

export const CallbackUrl = Schema.String.check(
  Schema.isMaxLength(512),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);

      return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        (url.port === "" || url.port === "443")
      );
    } catch {
      return false;
    }
  }),
);

export const OAuthRedirectUrl = Schema.Union([
  CallbackUrl,
  Schema.Literal("http://localhost:3000/oauth/twitch/callback"),
]);
