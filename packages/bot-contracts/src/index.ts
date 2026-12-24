import type { OwnerView } from "@arctools/twitch/owner";
import type {
  AccountError,
  TwitchAccount,
  TwitchEnrollment,
} from "@arctools/twitch/server";
import type { Effect } from "effect";

type DomainOperations = {
  readonly enrollmentBegin: (typeof TwitchEnrollment.Service)["begin"];
  readonly enrollmentComplete: (typeof TwitchEnrollment.Service)["complete"];
  readonly enrollmentLeave: (typeof TwitchEnrollment.Service)["leave"];
  readonly enrollmentStatus: (typeof TwitchEnrollment.Service)["status"];
  readonly completeOperatorOAuth: (
    input: Omit<
      Parameters<(typeof TwitchAccount.Service)["completeOAuth"]>[0],
      "operator"
    >,
  ) => ReturnType<(typeof TwitchAccount.Service)["completeOAuth"]>;
  /** Takes the sign-in state and returns the Twitch page to open. */
  readonly ownerBegin: (state: string) => Effect.Effect<string, AccountError>;
  /** Takes Twitch's code and returns a session. */
  readonly ownerSignIn: (code: string) => Effect.Effect<string, AccountError>;
  readonly ownerStatus: (
    session: string,
  ) => Effect.Effect<OwnerView, AccountError>;
  readonly ownerRepair: (
    session: string,
  ) => Effect.Effect<OwnerView, AccountError>;
};

export type BotOperations<R = never> = {
  readonly [K in keyof DomainOperations]: (
    ...args: Parameters<DomainOperations[K]>
  ) => Effect.Effect<
    Effect.Success<ReturnType<DomainOperations[K]>>,
    Effect.Error<ReturnType<DomainOperations[K]>>,
    R
  >;
};
