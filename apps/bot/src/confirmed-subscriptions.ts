import { Context, Effect, Layer, MutableHashMap, Option } from "effect";

const confirmedMs = 60_000;

/**
 * Remembers which Twitch subscriptions the account recently confirmed.
 *
 * Every chat message arrives as a notification, and the first ones prove that
 * a new subscription works. After that an ordinary message tells the account
 * nothing, so ingress can acknowledge it without calling the account. The
 * memory belongs to one Worker isolate and expires after a minute. Losing it
 * only repeats a confirmation.
 */
export class ConfirmedSubscriptions extends Context.Service<
  ConfirmedSubscriptions,
  {
    readonly remember: (id: string, now: number) => void;
    readonly isRecent: (id: string, now: number) => boolean;
  }
>()("@arctools/ConfirmedSubscriptions") {
  static readonly layer = Layer.effect(
    ConfirmedSubscriptions,
    Effect.sync(() => {
      const expiries = MutableHashMap.empty<string, number>();

      return ConfirmedSubscriptions.of({
        remember: (id: string, now: number) => {
          for (const [key, expiresAt] of expiries)
            if (expiresAt <= now) MutableHashMap.remove(expiries, key);

          MutableHashMap.set(expiries, id, now + confirmedMs);
        },
        isRecent: (id: string, now: number) =>
          MutableHashMap.get(expiries, id).pipe(
            Option.exists((expiresAt) => now < expiresAt),
          ),
      });
    }),
  );
}
