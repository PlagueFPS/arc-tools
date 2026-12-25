import { localWebsiteOrigin } from "@arctools/bot-contracts/origins";
import { AccountError } from "@arctools/twitch/server";
import { Array as Arr, Effect, Option, String as Str } from "effect";

export interface CookiePolicy {
  readonly name: string;
  readonly secure: boolean;
}

/**
 * How a private cookie is stored for the origin a request came to: Secure on
 * HTTPS, a separate name on the exact local origin, and not at all elsewhere.
 */
export const cookiePolicy = (
  request: Request,
  purpose: string,
): Option.Option<CookiePolicy> => {
  const url = new URL(request.url);

  if (url.origin === localWebsiteOrigin)
    return Option.some({ name: `arctools-${purpose}-local`, secure: false });

  if (url.protocol === "https:")
    return Option.some({ name: `__Host-arctools-${purpose}`, secure: true });

  return Option.none();
};

/** Reads one cookie. A repeated name is refused, since either could be planted. */
export const readCookie = Effect.fnUntraced(function* (
  request: Request,
  policy: CookiePolicy,
) {
  const cookie = request.headers.get("cookie") ?? "";

  if (cookie.length > 4096) return yield* new AccountError({ code: "input" });

  const values = Arr.filter(
    Arr.map(Str.split(cookie, ";"), (entry) => Str.trim(entry)),
    // oxlint-disable-next-line effecttsgo/prefer-effect-string -- Native split preserves the limit argument.
    (entry) => entry.split("=", 1)[0] === policy.name,
  );

  if (values.length > 1) return yield* new AccountError({ code: "input" });

  return Option.map(Arr.head(values), Str.slice(policy.name.length + 1));
});

export const setCookie = (
  policy: CookiePolicy,
  value: string,
  options: {
    readonly sameSite: "Lax" | "Strict";
    readonly maxAgeSeconds: number;
  },
) =>
  `${policy.name}=${value}; Path=/${policy.secure ? "; Secure" : ""}; HttpOnly; SameSite=${options.sameSite}; Max-Age=${options.maxAgeSeconds}`;

/** Whether a request that changes something was sent by our own pages. */
export const isSameOrigin = (request: Request) => {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");

  return (
    origin !== null &&
    origin === new URL(request.url).origin &&
    (site === null || site === "same-origin")
  );
};
