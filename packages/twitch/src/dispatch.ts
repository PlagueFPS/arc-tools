import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { digest } from "@arctools/utils/http";
import {
  Clock,
  Effect,
  Match,
  Predicate,
  Schema,
  Array as Arr,
  Option,
  Record as Rec,
} from "effect";

import type { AccountIdentity } from "./account.js";
import {
  AccountError,
  type AccountStatus,
  Dispatch,
  type DispatchOutcome,
} from "./contracts.js";
import type { TwitchProvider } from "./provider.js";
import { Deadline } from "./schemas.js";
import {
  type AccountState,
  type AccountStore,
  type ChannelDispatchState,
  desiredChannels,
  policy,
  reclaimSend,
  reserveAt,
  type SharedAccount,
} from "./state.js";

interface DispatchDependencies {
  /** Identifies this activation, so an interrupted send is never repeated. */
  readonly instance: string;
  readonly senderKind: AccountIdentity["senderKind"];
  readonly store: typeof AccountStore.Service;
  readonly provider: typeof TwitchProvider.Service;
  readonly isCurrent: (state: Pick<AccountState, "revision">) => boolean;
  readonly decideChannel: (
    state: ChannelDispatchState,
    id: string,
  ) => { readonly kind: AccountStatus["setup"] };
  /** Serializes work on one channel. */
  readonly gated: <A, E, R>(
    id: string,
    operation: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly appToken: () => Effect.Effect<
    { readonly token: string; readonly generation: string },
    AccountError
  >;
  readonly invalidateSession: (
    state: SharedAccount,
    generation: string,
  ) => void;
}

/**
 * Sends one chat message at most once. The attempt is recorded before the
 * request leaves, so a repeated call returns the recorded outcome, and an
 * interrupted send becomes ambiguous instead of being sent again.
 */
export const dispatchOperation = ({
  instance,
  senderKind,
  store,
  provider,
  isCurrent,
  decideChannel,
  gated,
  appToken,
  invalidateSession,
}: DispatchDependencies) => {
  return Effect.fn("TwitchAccount.dispatch")(function* (
    input: Dispatch,
  ): Effect.fn.Return<DispatchOutcome, AccountError> {
    const valid = yield* Schema.decodeEffect(Dispatch)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    const fingerprint = yield* digest(
      yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
        valid,
      ).pipe(Effect.orDie),
    );

    const first = yield* Clock.currentTimeMillis;

    const read = yield* store.sendAttempt((state) => {
      reclaimSend(state, first);
      const previous = state.attempts[valid.attemptId];

      if (previous?.kind === "sending" && !previous.source) {
        state.attempts[valid.attemptId] = {
          ...previous,
          kind: "terminal",
          outcome: { kind: "ambiguous" },
          privateCode: "interrupted",
        };

        return Option.some<DispatchOutcome>({ kind: "ambiguous" });
      }

      if (previous && previous.fingerprint !== fingerprint)
        return Option.some<DispatchOutcome>({ kind: "rejected" });

      const recorded = Match.value(previous).pipe(
        Match.when(Predicate.isUndefined, () => Option.none<DispatchOutcome>()),
        Match.discriminatorsExhaustive("kind")({
          terminal: (previous) => Option.some(previous.outcome),
          sending: (previous): Option.Option<DispatchOutcome> => {
            if (previous.instance !== instance || first >= previous.deadline)
              state.attempts[valid.attemptId] = {
                ...previous,
                kind: "terminal",
                outcome: { kind: "ambiguous" },
                privateCode: "interrupted",
              };

            return Option.some({ kind: "ambiguous" });
          },
          waiting: () => Option.none<DispatchOutcome>(),
        }),
      );

      if (Option.isSome(recorded)) return recorded;

      if (first >= valid.deadline)
        return Option.some<DispatchOutcome>({ kind: "expired" });

      if (!isCurrent(state))
        return Option.some<DispatchOutcome>({ kind: "rejected" });

      return Option.none<DispatchOutcome>();
    });

    if (Option.isSome(read)) return read.value;

    const usable = yield* store.channelDispatch(
      valid.broadcasterId,
      (state) => {
        for (const [id, entry] of Rec.toEntries(state.revoked))
          if (entry.until <= first && entry.deleteDue === null)
            delete state.revoked[id];
        const life = state.lifecycle[valid.broadcasterId];

        return (
          life?.kind === "installed" &&
          life.id === valid.source.installationId &&
          state.subscriptions[valid.broadcasterId]?.id ===
            valid.source.subscriptionId &&
          decideChannel(state, valid.broadcasterId).kind === "ready"
        );
      },
    );

    if (!usable)
      return yield* store.sendAttempt((state): DispatchOutcome => {
        const prior = state.attempts[valid.attemptId];

        if (prior?.kind === "sending") return { kind: "ambiguous" };

        if (prior?.kind === "terminal") return prior.outcome;
        state.attempts[valid.attemptId] = {
          kind: "terminal",
          channel: valid.broadcasterId,
          source: valid.source,
          fingerprint,
          deadline: valid.deadline,
          retainUntil: valid.deadline + policy.attemptGraceMs,
          outcome: { kind: "rejected" },
          privateCode: "unavailable",
        };

        return { kind: "rejected" };
      });

    const session = yield* appToken().pipe(Effect.orElseSucceed(() => null));

    if (!session) {
      const now = yield* Clock.currentTimeMillis;

      return now + 1_000 < valid.deadline
        ? { kind: "retryable", retryAt: Deadline.make(now + 1_000) }
        : { kind: "expired" };
    }

    return yield* gated(
      valid.broadcasterId,
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const owner = yield* secureRandomUUID;

        const claimed = yield* store.channelDispatch(
          valid.broadcasterId,
          (state) => {
            reclaimSend(state, now);

            for (const [key, tombstone] of Rec.toEntries(state.revoked))
              if (tombstone.until <= now && tombstone.deleteDue === null)
                delete state.revoked[key];
            const prior = state.attempts[valid.attemptId];

            if (prior && prior.fingerprint !== fingerprint)
              return {
                kind: "outcome",
                outcome: { kind: "rejected" },
              } as const;

            const recorded = Match.value(prior).pipe(
              Match.when(Predicate.isUndefined, () =>
                Option.none<DispatchOutcome>(),
              ),
              Match.discriminatorsExhaustive("kind")({
                terminal: (prior) => Option.some(prior.outcome),
                sending: () =>
                  Option.some<DispatchOutcome>({ kind: "ambiguous" }),
                waiting: () => Option.none<DispatchOutcome>(),
              }),
            );

            if (Option.isSome(recorded))
              return { kind: "outcome", outcome: recorded.value } as const;

            if (now >= valid.deadline)
              return { kind: "outcome", outcome: { kind: "expired" } } as const;
            const retainUntil = valid.deadline + policy.attemptGraceMs;

            if (
              !prior &&
              Rec.keys(state.attempts).length >= policy.maxAttempts
            ) {
              const availableAt = Math.min(
                ...Arr.map(
                  Rec.values(state.attempts),
                  (attempt) => attempt.retainUntil,
                ),
              );

              if (availableAt < valid.deadline)
                return {
                  kind: "outcome",
                  outcome: {
                    kind: "retryable",
                    retryAt: Deadline.make(availableAt),
                  },
                } as const;

              return { kind: "outcome", outcome: { kind: "expired" } } as const;
            }

            const channel = Arr.findFirst(
              desiredChannels(state, senderKind),
              (channel) => !!(channel.id === valid.broadcasterId),
            );

            const sender = state.sender;
            const life = state.lifecycle[valid.broadcasterId];

            if (
              life?.kind !== "installed" ||
              life.id !== valid.source.installationId ||
              state.subscriptions[valid.broadcasterId]?.id !==
                valid.source.subscriptionId ||
              Option.isNone(channel) ||
              !sender ||
              decideChannel(state, channel.value.id).kind !== "ready"
            ) {
              state.attempts[valid.attemptId] = {
                kind: "terminal",
                channel: valid.broadcasterId,
                source: valid.source,
                fingerprint,
                deadline: valid.deadline,
                retainUntil,
                outcome: { kind: "rejected" },
                privateCode: "unavailable",
              };

              return {
                kind: "outcome",
                outcome: { kind: "rejected" },
              } as const;
            }

            if (state.session?.generation !== session.generation) {
              const retryAt = now + 100;

              return {
                kind: "outcome",
                outcome: (retryAt < valid.deadline
                  ? { kind: "retryable", retryAt: Deadline.make(retryAt) }
                  : { kind: "expired" }) satisfies DispatchOutcome,
              } as const;
            }

            const retryAt = reserveAt(state, channel.value.id, now);

            if (retryAt > now) {
              if (retryAt >= valid.deadline) {
                state.attempts[valid.attemptId] = {
                  kind: "terminal",
                  channel: valid.broadcasterId,
                  source: valid.source,
                  fingerprint,
                  deadline: valid.deadline,
                  retainUntil,
                  outcome: { kind: "expired" },
                  privateCode: "rate-deadline",
                };

                return {
                  kind: "outcome",
                  outcome: { kind: "expired" },
                } as const;
              }

              state.attempts[valid.attemptId] = {
                kind: "waiting",
                channel: valid.broadcasterId,
                source: valid.source,
                fingerprint,
                deadline: valid.deadline,
                retainUntil,
                retryAt,
              };

              return {
                kind: "outcome",
                outcome: { kind: "retryable", retryAt: Deadline.make(retryAt) },
              } as const;
            }

            state.reservations = [
              ...state.reservations,
              { channel: channel.value.id, at: now },
            ];
            state.attempts[valid.attemptId] = {
              kind: "sending",
              channel: valid.broadcasterId,
              source: valid.source,
              fingerprint,
              deadline: valid.deadline,
              retainUntil,
              owner,
              instance,
            };

            return { kind: "send", sender: sender.id } as const;
          },
        );

        if (claimed.kind === "outcome") return claimed.outcome;

        const result = yield* provider.send(
          session.token,
          claimed.sender,
          valid,
        );

        const completed = yield* Clock.currentTimeMillis;

        const outcome = yield* store.sendAttempt((state): DispatchOutcome => {
          if (result.kind === "unauthorized")
            invalidateSession(state, session.generation);

          const prior = state.attempts[valid.attemptId];

          if (prior?.kind !== "sending" || prior.owner !== owner)
            return { kind: "ambiguous" };

          if (Predicate.isNotUndefined(result.blockedUntil))
            state.apiBlockedUntil = Math.max(
              state.apiBlockedUntil,
              result.blockedUntil,
            );

          const outcome = Match.value(result).pipe(
            Match.whenOr(
              { kind: "limited" },
              { kind: "unauthorized" },
              (result): DispatchOutcome => {
                const retryAt =
                  result.kind === "limited" ? result.retryAt : completed + 100;

                if (result.kind === "limited")
                  state.apiBlockedUntil = Math.max(
                    state.apiBlockedUntil,
                    retryAt,
                  );

                if (retryAt < valid.deadline) {
                  state.attempts[valid.attemptId] = {
                    kind: "waiting",
                    channel: valid.broadcasterId,
                    source: valid.source,
                    fingerprint,
                    deadline: valid.deadline,
                    retainUntil: prior.retainUntil,
                    retryAt,
                  };

                  return { kind: "retryable", retryAt: Deadline.make(retryAt) };
                }

                return { kind: "expired" };
              },
            ),
            Match.discriminatorsExhaustive("kind")({
              sent: (result): DispatchOutcome => ({
                kind: "sent",
                messageId: result.messageId,
              }),
              rejected: (): DispatchOutcome => ({ kind: "rejected" }),
              ambiguous: (): DispatchOutcome => ({ kind: "ambiguous" }),
              expired: (): DispatchOutcome => ({ kind: "expired" }),
            }),
          );

          if (outcome.kind === "retryable") return outcome;
          state.attempts[valid.attemptId] = {
            kind: "terminal",
            channel: valid.broadcasterId,
            source: valid.source,
            fingerprint,
            deadline: valid.deadline,
            retainUntil: prior.retainUntil,
            outcome,
            privateCode: result.kind === "rejected" ? result.code : null,
          };

          return outcome;
        });

        yield* Effect.logInfo("Twitch dispatch complete").pipe(
          Effect.annotateLogs({ outcome: outcome.kind }),
        );

        return outcome;
      }),
    );
  });
};
