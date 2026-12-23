import { Predicate, Array as Arr, Option, Record as Rec } from "effect";

import type { AccountStatus } from "../contracts.js";
import { BroadcasterId } from "../schemas.js";
import {
  type AccountConfig,
  senderScopes,
  broadcasterScopes,
} from "./config.js";
import {
  type AccountState,
  type ChannelDispatchState,
  desiredChannels,
  isAuthorizationLoss,
  policy,
} from "./state.js";

export const granted = (
  state: Pick<AccountState, "grants">,
  id: string,
  scopes: readonly string[],
) => Arr.every(scopes, (scope) => !!state.grants[id]?.includes(scope));

export const liveSubscription = (status: string) =>
  status === "enabled" || status === "webhook_callback_verification_pending";

export const lifecycleSnapshot = (state: Pick<AccountState, "lifecycle">) =>
  JSON.stringify(
    Arr.map(Rec.toEntries(state.lifecycle), ([id, life]) => [
      id,
      life.kind === "installed" ? { ...life, recovery: null } : life,
    ]),
  );

/** Twitch users keep their ID when they change their login. */
export const renameChannel = (
  state: AccountState,
  id: string,
  login: string,
) => {
  const rename = <A extends { readonly id: string; readonly login: string }>(
    members: readonly A[],
  ) =>
    Arr.map(members, (member) =>
      member.id === id ? { ...member, login } : member,
    );

  state.channels = rename(state.channels);
  state.publicMembers = rename(state.publicMembers);
};

export const retireId = (state: AccountState, id: string, now: number) => {
  const prior = state.revoked[id];
  state.revoked[id] = {
    until: Math.max(prior?.until ?? 0, now + policy.revocationMs),
    reason: prior?.reason ?? "retired",
    deleteDue: prior?.deleteDue ?? now + 1,
    deleteVersion: (prior?.deleteVersion ?? 0) + 1,
    deleteClaim: null,
  };
};

export const recover = (state: AccountState, id: string, now: number) => {
  const value = state.lifecycle[id];

  if (value?.kind !== "installed" || value.recovery) return;
  state.lifecycle[id] = {
    ...value,
    version: value.version + 1,
    recovery: { due: now + 60_000, stage: 1 },
  };
};

/**
 * What this configuration allows for each channel: whether it can chat, and the
 * state changes that follow when it is removed or loses its authorization.
 */
export const channelRules = (config: AccountConfig) => {
  const current = (state: Pick<AccountState, "revision">) =>
    state.revision === config.revision;

  const matchesTarget = (
    state: Pick<
      AccountState,
      "revision" | "channels" | "publicMembers" | "sender" | "lifecycle"
    >,
    record: AccountState["subscriptions"][string],
  ) =>
    current(state) &&
    Arr.some(
      desiredChannels(state, config.identity.senderKind),
      (channel) => !!(channel.id === record.broadcasterId),
    ) &&
    state.sender?.id === record.senderId &&
    record.callback === config.callback &&
    record.binding === config.subscriptionBinding;

  const decideChannel = (state: ChannelDispatchState, id: string) => {
    const record = state.subscriptions[id];

    const confirmed =
      Predicate.isNotUndefined(record) &&
      record.broadcasterId === id &&
      matchesTarget(state, record) &&
      !state.revoked[record.id];

    const subscription = Predicate.isUndefined(record)
      ? "missing"
      : !confirmed
        ? "obsolete"
        : record.status;

    let kind: AccountStatus["setup"];

    if (
      !current(state) ||
      !state.sender ||
      !Arr.some(
        desiredChannels(state, config.identity.senderKind),
        (channel) => !!(channel.id === id),
      )
    )
      kind = "unresolved";
    else if (record && (!confirmed || !liveSubscription(record.status)))
      kind = "repair-required";
    else if (
      !granted(state, state.sender.id, senderScopes) ||
      !granted(state, id, broadcasterScopes)
    )
      kind = "authorization-required";
    else if (!config.webhookReady) kind = "ingress-required";
    else kind = confirmed && record.status === "enabled" ? "ready" : "pending";

    return {
      kind,
      subscription,
      confirmed: confirmed && liveSubscription(record.status),
    };
  };

  const ownsSetup = (
    state: AccountState,
    owner: string,
    generation: number,
    now: number,
  ) =>
    current(state) &&
    state.authGeneration === generation &&
    state.setupLease?.owner === owner &&
    state.setupLease.revision === config.revision &&
    state.setupLease.generation === generation &&
    state.setupLease.until > now;

  const removeChannel = (state: AccountState, id: string, now: number) => {
    if (state.lifecycle[id]?.kind === "removed") return;
    state.publicRevocationGeneration++;
    state.lifecycle[id] = {
      kind: "removed",
      sequence: state.publicRevocationGeneration,
    };
    const record = state.subscriptions[id];

    if (record) retireId(state, record.id, now);
    delete state.subscriptions[id];

    const login = Arr.findFirst(
      desiredChannels(state, config.identity.senderKind),
      (member) => member.id === id,
    ).pipe(
      Option.orElse(() =>
        Arr.findFirst(state.publicMembers, (member) => member.id === id),
      ),
      Option.orElse(() =>
        Arr.findFirst(state.channels, (member) => member.id === id),
      ),
      Option.map((member) => member.login),
      Option.getOrElse(() => "channel"),
    );

    state.channels = Arr.filter(
      state.channels,
      (member) => !!(member.id !== id),
    );
    state.publicMembers = Arr.filter(
      state.publicMembers,
      (member) => !!(member.id !== id),
    );

    const scopes = Arr.filter(
      state.grants[id] ?? [],
      (scope) => !!(scope !== "channel:bot"),
    );

    if (scopes.length) state.grants[id] = scopes;
    else delete state.grants[id];

    for (const [key, attempt] of Rec.toEntries(state.attempts))
      if (attempt.channel === id && attempt.kind === "waiting")
        state.attempts[key] = {
          ...attempt,
          kind: "terminal",
          outcome: { kind: "rejected" },
          privateCode: "removed",
        };
    state.oauth = Arr.filter(state.oauth, (entry) => !!(entry.userId !== id));
    state.setupLease = null;
    state.enrollments = Arr.map(state.enrollments, (entry) =>
      entry.phase.kind === "member" && entry.phase.broadcasterId === id
        ? {
            ...entry,
            phase: {
              kind: "left",
              broadcasterId: BroadcasterId.make(id),
              login,
            },
          }
        : entry,
    );
  };

  const revokeSubscription = (
    state: AccountState,
    observation: Pick<
      AccountState["subscriptions"][string],
      "id" | "broadcasterId" | "senderId" | "status"
    >,
    now: number,
  ) => {
    const record = state.subscriptions[observation.broadcasterId];

    if (
      !record ||
      record.id !== observation.id ||
      !matchesTarget(state, record)
    )
      return;

    if (isAuthorizationLoss(observation.status)) {
      const login = Arr.findFirst(
        desiredChannels(state, config.identity.senderKind),
        (member) => member.id === observation.broadcasterId,
      ).pipe(
        Option.map((member) => member.login),
        Option.getOrElse(() => "channel"),
      );

      removeChannel(state, observation.broadcasterId, now);
      state.enrollments = Arr.map(state.enrollments, (entry) =>
        entry.phase.kind === "left" &&
        entry.phase.broadcasterId === observation.broadcasterId
          ? { ...entry, phase: { ...entry.phase, login } }
          : entry,
      );
      state.revoked[observation.id] = {
        until: now + policy.revocationMs,
        reason: "authorization-revoked",
        deleteDue: now + 1,
        deleteVersion: (state.revoked[observation.id]?.deleteVersion ?? 0) + 1,
        deleteClaim: null,
      };
    } else {
      state.subscriptions[observation.broadcasterId] = {
        ...record,
        status: observation.status,
      };
      recover(state, observation.broadcasterId, now);
    }
  };

  return {
    current,
    matchesTarget,
    decideChannel,
    ownsSetup,
    removeChannel,
    revokeSubscription,
  };
};

export type ChannelRules = ReturnType<typeof channelRules>;
