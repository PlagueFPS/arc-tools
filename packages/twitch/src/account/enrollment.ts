import { randomUUID as secureRandomUUID, digest } from "@arctools/utils/http";
import { Clock, Effect, Match, Schema, Array as Arr, Option } from "effect";

import {
  AccountError,
  InstallationId,
  EnrollmentBegin,
  EnrollmentCompletion,
  EnrollmentSession,
  type EnrollmentStatus,
  TwitchEnrollment,
} from "../contracts.js";
import { BroadcasterId } from "../schemas.js";
import { granted, retireId } from "./channels.js";
import {
  senderScopes,
  broadcasterScopes,
  CallbackUrl,
  OAuthRedirectUrl,
} from "./config.js";
import type { AccountContext } from "./context.js";
import { desiredChannels, policy } from "./state.js";

/**
 * Public enrollment: a broadcaster connects a channel from the website, checks on
 * it and leaves.
 */
export const enrollmentOperations = ({
  config,
  store,
  provider,
  rules,
  gates,
}: AccountContext) => {
  const { current, decideChannel, removeChannel } = rules;
  const { gated } = gates;

  const enrollmentStatus = Effect.fnUntraced(function* (
    session: typeof EnrollmentSession.Type,
  ): Effect.fn.Return<EnrollmentStatus, AccountError> {
    const valid = yield* Schema.decodeEffect(EnrollmentSession)(session).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    const now = yield* Clock.currentTimeMillis;

    return yield* store.update((state): EnrollmentStatus => {
      const entry = Arr.findFirst(
        state.enrollments,
        (entry) => !!(entry.session === valid),
      );

      if (config.identity.senderKind !== "bot")
        return { kind: "failed", reason: "unavailable" };

      if (Option.isNone(entry) || entry.value.expiresAt <= now)
        return { kind: "failed", reason: "expired" };

      if (entry.value.phase.kind === "left")
        return state.lifecycle[entry.value.phase.broadcasterId]?.kind ===
          "removed"
          ? { kind: "left", login: entry.value.phase.login }
          : { kind: "failed", reason: "expired" };

      if (
        !current(state) ||
        entry.value.revision !== config.revision ||
        (entry.value.phase.kind !== "member" &&
          entry.value.generation !== state.authGeneration)
      )
        return { kind: "failed", reason: "authorization-required" };

      return Match.value(entry.value.phase).pipe(
        Match.when(
          { kind: "failed" },
          (phase) => ({ kind: "failed", reason: phase.reason }) as const,
        ),
        Match.when({ kind: "pending" }, () => ({ kind: "pending" }) as const),
        Match.when({ kind: "exchanging" }, (phase) =>
          phase.lease.until > now
            ? ({ kind: "pending" } as const)
            : ({ kind: "failed", reason: "expired" } as const),
        ),
        Match.when({ kind: "member" }, (phase): EnrollmentStatus => {
          const id = phase.broadcasterId;

          const member = Arr.findFirst(
            desiredChannels(state, config.identity.senderKind),
            (channel) => !!(channel.id === id),
          );

          if (Option.isNone(member))
            return { kind: "failed", reason: "authorization-required" };

          if (!state.sender)
            return {
              kind: "attention-required",
              login: member.value.login,
              reason: "setup-required",
            };

          if (!granted(state, state.sender.id, senderScopes))
            return {
              kind: "attention-required",
              login: member.value.login,
              reason: "sender-authorization-required",
            };

          if (!granted(state, id, broadcasterScopes))
            return {
              kind: "attention-required",
              login: member.value.login,
              reason: "broadcaster-authorization-required",
            };

          if (!config.webhookReady)
            return {
              kind: "attention-required",
              login: member.value.login,
              reason: "ingress-required",
            };

          return Match.value(decideChannel(state, id)).pipe(
            Match.when({ kind: "ready" }, (): EnrollmentStatus => ({
              kind: "ready",
              login: member.value.login,
            })),
            Match.when(
              { kind: Match.is("pending", "repair-required") },
              (): EnrollmentStatus => ({
                kind: "recovering",
                login: member.value.login,
              }),
            ),
            Match.orElse((): EnrollmentStatus => ({
              kind: "attention-required",
              login: member.value.login,
              reason: "setup-required",
            })),
          );
        }),
        Match.exhaustive,
      );
    });
  });

  const beginEnrollment = Effect.fnUntraced(function* (input: EnrollmentBegin) {
    const valid = yield* Schema.decodeEffect(EnrollmentBegin)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    if (
      config.identity.senderKind !== "bot" ||
      !config.webhookReady ||
      !Schema.is(CallbackUrl)(config.callback) ||
      !Schema.is(OAuthRedirectUrl)(config.redirect)
    )
      return yield* new AccountError({ code: "configuration" });
    const now = yield* Clock.currentTimeMillis;
    const nonce = yield* digest(valid.state);

    const result = yield* store.update((state) => {
      if (
        !current(state) ||
        !state.sender ||
        !granted(state, state.sender.id, senderScopes)
      )
        return "configuration";

      const retained = Arr.filter(
        state.enrollments,
        (entry) =>
          !!(entry.expiresAt > now && entry.session !== valid.previousSession),
      );

      if (
        Arr.filter(
          retained,
          (entry) =>
            !!(
              entry.phase.kind === "pending" ||
              entry.phase.kind === "exchanging"
            ),
        ).length >= policy.maxEnrollmentIntents
      )
        return "capacity";

      const left = Arr.filter(
        retained,
        (entry) => !!(entry.phase.kind === "left"),
      );

      const active = Arr.filter(
        retained,
        (entry) =>
          !!(entry.phase.kind !== "failed" && entry.phase.kind !== "left"),
      );

      const failureSlots =
        policy.maxChannels + policy.maxEnrollmentIntents - active.length - 1;

      const failures = Arr.filter(
        retained,
        (entry) => !!(entry.phase.kind === "failed"),
      ).slice(0, failureSlots);

      state.enrollments = [
        ...active,
        ...left,
        ...failures,
        {
          session: valid.session,
          nonce,
          revision: config.revision,
          generation: state.authGeneration,
          publicRevocationGeneration: state.publicRevocationGeneration,
          expiresAt: now + policy.oauthMs,
          phase: { kind: "pending" },
        },
      ];

      return "stored";
    });

    if (result !== "stored") return yield* new AccountError({ code: result });

    const params = new URLSearchParams({
      client_id: config.identity.twitchClientId,
      redirect_uri: config.redirect,
      response_type: "code",
      scope: Arr.join(broadcasterScopes, " "),
      state: valid.state,
      force_verify: "true",
    });

    return `https://id.twitch.tv/oauth2/authorize?${params}`;
  });

  const completeEnrollment = Effect.fnUntraced(function* (
    input: EnrollmentCompletion,
  ) {
    const valid = yield* Schema.decodeEffect(EnrollmentCompletion)(input).pipe(
      Effect.mapError(() => new AccountError({ code: "input" })),
    );

    if (config.identity.senderKind !== "bot")
      return yield* new AccountError({ code: "configuration" });
    const clock = yield* Clock.Clock;
    const nonce = yield* digest(valid.state);
    const owner = yield* secureRandomUUID;

    const claimed = yield* store.update((state) => {
      const now = clock.currentTimeMillisUnsafe();

      const entry = Option.getOrUndefined(
        Arr.findFirst(
          state.enrollments,
          (entry) =>
            !!(entry.session === valid.session && entry.nonce === nonce),
        ),
      );

      if (
        !current(state) ||
        !entry ||
        entry.phase.kind !== "pending" ||
        entry.revision !== config.revision ||
        entry.generation !== state.authGeneration ||
        entry.expiresAt <= now
      )
        return null;
      state.enrollments = Arr.map(state.enrollments, (candidate) =>
        candidate === entry
          ? {
              ...candidate,
              phase:
                valid.outcome.kind === "denied"
                  ? { kind: "failed", reason: "denied" }
                  : {
                      kind: "exchanging",
                      lease: {
                        owner,
                        until: Math.min(
                          entry.expiresAt,
                          now + policy.enrollmentLeaseMs,
                        ),
                      },
                    },
            }
          : candidate,
      );

      return {
        entry,
        until: Math.min(entry.expiresAt, now + policy.enrollmentLeaseMs),
      };
    });

    if (!claimed) return yield* new AccountError({ code: "state" });

    if (valid.outcome.kind === "denied")
      return yield* enrollmentStatus(valid.session);
    const code = valid.outcome.code;

    const run = Effect.fnUntraced(function* () {
      const token = yield* provider.exchange(code);
      const grant = yield* provider.validate(token.access_token);

      if (
        grant.client_id !== config.identity.twitchClientId ||
        token.expires_in <= 0 ||
        grant.expires_in <= 0
      )
        return yield* new AccountError({ code: "client" });

      const userId = yield* Schema.decodeUnknownEffect(BroadcasterId)(
        grant.user_id,
      ).pipe(Effect.mapError(() => new AccountError({ code: "identity" })));

      const login = yield* Schema.decodeUnknownEffect(
        Schema.String.check(Schema.isPattern(/^[a-z0-9_]{1,25}$/)),
      )(grant.login).pipe(
        Effect.mapError(() => new AccountError({ code: "identity" })),
      );

      if (
        !Arr.every(
          broadcasterScopes,
          (scope) => !!grant.scopes?.includes(scope),
        )
      )
        return yield* new AccountError({ code: "scopes" });
      const users = yield* provider.users(token.access_token, [login]);

      if (
        !Arr.some(
          users,
          (user) => !!(user.id === userId && user.login === login),
        )
      )
        return yield* new AccountError({ code: "identity" });

      const result = yield* store.update((state) => {
        const completed = clock.currentTimeMillisUnsafe();

        const entry = Option.getOrUndefined(
          Arr.findFirst(
            state.enrollments,
            (entry) =>
              !!(entry.session === valid.session && entry.nonce === nonce),
          ),
        );

        if (
          !current(state) ||
          state.authGeneration !== claimed.entry.generation ||
          !entry ||
          entry.phase.kind !== "exchanging" ||
          entry.phase.lease.owner !== owner ||
          entry.phase.lease.until <= completed ||
          entry.expiresAt <= completed ||
          entry.revision !== config.revision
        )
          return "state";

        const member = Option.getOrUndefined(
          Arr.findFirst(
            state.publicMembers,
            (member) => !!(member.id === userId),
          ),
        );

        if (
          Math.max(
            member?.revocationGeneration ?? 0,
            state.lifecycle[userId]?.sequence ?? 0,
          ) > claimed.entry.publicRevocationGeneration
        )
          return "state";

        const existing = Option.getOrUndefined(
          Arr.findFirst(
            desiredChannels(state, config.identity.senderKind),
            (channel) => !!(channel.id === userId),
          ),
        );

        if (
          !existing &&
          desiredChannels(state, config.identity.senderKind).length >=
            policy.maxChannels
        ) {
          state.enrollments = Arr.map(state.enrollments, (candidate) =>
            candidate === entry
              ? { ...candidate, phase: { kind: "failed", reason: "capacity" } }
              : candidate,
          );

          return "capacity";
        }

        const configured = Option.getOrUndefined(
          Arr.findFirst(state.channels, (channel) => !!(channel.id === userId)),
        );

        if (configured && configured.login !== login) return "identity";

        if (!existing)
          state.publicMembers = [
            ...state.publicMembers,
            { id: userId, login, revocationGeneration: 0, cleanupAfter: null },
          ];
        else
          state.publicMembers = Arr.map(state.publicMembers, (member) =>
            member.id === userId
              ? { ...member, login, cleanupAfter: null }
              : member,
          );
        const previousLife = state.lifecycle[userId];
        const previousRecord = state.subscriptions[userId];

        if (previousRecord) retireId(state, previousRecord.id, completed);
        delete state.subscriptions[userId];
        state.lifecycle[userId] = {
          kind: "installed",
          negative: null,
          id:
            previousLife?.kind === "installed"
              ? previousLife.id
              : // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- The atomic state-update callback allocates a fresh secure ID synchronously for each new installation.
                InstallationId.make(crypto.randomUUID()),
          sequence: previousLife?.sequence ?? 0,
          version:
            previousLife?.kind === "installed" ? previousLife.version + 1 : 0,
          create: null,
          recovery: { due: completed + 1, stage: 0 },
        };
        state.grants[userId] = Arr.dedupe([
          ...(state.grants[userId] ?? []),
          ...broadcasterScopes,
        ]);
        state.enrollments = Arr.map(
          Arr.filter(
            state.enrollments,
            (candidate) =>
              !!(
                candidate === entry ||
                (candidate.phase.kind !== "member" &&
                  candidate.phase.kind !== "left") ||
                candidate.phase.broadcasterId !== userId
              ),
          ),
          (candidate) =>
            candidate === entry
              ? {
                  ...candidate,
                  expiresAt: completed + policy.enrollmentSessionMs,
                  phase: { kind: "member", broadcasterId: userId },
                }
              : candidate,
        );

        return "saved";
      });

      if (result !== "saved") return yield* new AccountError({ code: result });

      return yield* enrollmentStatus(valid.session);
    });

    return yield* run().pipe(
      Effect.timeoutOrElse({
        duration: Math.max(0, claimed.until - clock.currentTimeMillisUnsafe()),
        orElse: () => new AccountError({ code: "state" }),
      }),
      Effect.tapError(() =>
        store.update((state) => {
          state.enrollments = Arr.map(state.enrollments, (entry) =>
            entry.session === valid.session &&
            entry.nonce === nonce &&
            entry.phase.kind === "exchanging" &&
            entry.phase.lease.owner === owner
              ? {
                  ...entry,
                  phase: { kind: "failed", reason: "authorization-failed" },
                }
              : entry,
          );
        }),
      ),
    );
  });

  const leaveEnrollment = Effect.fnUntraced(function* (
    session: typeof EnrollmentSession.Type,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const clock = yield* Clock.Clock;

    const id = yield* store.update((state) =>
      Arr.findFirst(
        state.enrollments,
        (entry) => entry.session === session && entry.expiresAt > now,
      ).pipe(
        Option.flatMap((entry) =>
          entry.phase.kind === "member" || entry.phase.kind === "left"
            ? Option.some(entry.phase.broadcasterId)
            : Option.none(),
        ),
      ),
    );

    if (Option.isNone(id)) return yield* new AccountError({ code: "state" });

    const result = yield* gated(
      id.value,
      store.update((state) => {
        const entry = Arr.findFirst(
          state.enrollments,
          (entry) =>
            entry.session === session &&
            entry.expiresAt > clock.currentTimeMillisUnsafe(),
        );

        if (Option.isNone(entry)) return Option.none();

        if (entry.value.phase.kind === "left")
          return state.lifecycle[entry.value.phase.broadcasterId]?.kind ===
            "removed"
            ? Option.some({
                kind: "left",
                login: entry.value.phase.login,
              } as const)
            : Option.none();

        if (!current(state) || entry.value.revision !== config.revision)
          return Option.none();

        if (entry.value.phase.kind !== "member") return Option.none();

        const member = Arr.findFirst(
          desiredChannels(state, config.identity.senderKind),
          (member) => member.id === id.value,
        );

        if (Option.isNone(member)) return Option.none();
        const login = member.value.login;
        removeChannel(state, id.value, clock.currentTimeMillisUnsafe());
        state.enrollments = Arr.map(state.enrollments, (candidate) =>
          candidate.session === session
            ? {
                ...candidate,
                phase: { kind: "left", broadcasterId: id.value, login },
              }
            : candidate,
        );

        return Option.some({ kind: "left", login } as const);
      }),
    );

    if (Option.isNone(result))
      return yield* new AccountError({ code: "state" });

    return result.value;
  });

  return TwitchEnrollment.of({
    leave: leaveEnrollment,
    begin: beginEnrollment,
    complete: completeEnrollment,
    status: enrollmentStatus,
  });
};
