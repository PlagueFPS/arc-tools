import {
  BroadcasterId,
  ChatSource,
  Deadline,
  Dispatch,
  ReplyId,
} from "@arctools/twitch/server";
import {
  Context,
  Effect,
  Option,
  Match,
  Schema,
  Array as Arr,
  Record as Rec,
} from "effect";

import { WorkId } from "../contracts.js";
import { DiscordResponse } from "../presentation.js";
import { Invocation } from "./contracts.js";

export const tenantPolicy = {
  retained: 1024,
  /**
   * Commands accepted but not finished. A Twitch channel sends one message a
   * second and a reply lasts ten, so more than ten could not be answered.
   */
  active: { twitch: 10, discord: 32 },
  rowBytes: 120 * 1024,
  reservation: 8 * 1024,
  retentionMs: 600_000,
  leaseMs: 4000,
  deliveryLeaseMs: 1000,
  computeMs: 2350,
  rpcMs: 2700,
} as const;

const Claim = Schema.Struct({
  generation: Schema.Int,
  activation: Schema.String,
  until: Schema.Finite,
});

export type Claim = typeof Claim.Type;

const common = {
  id: WorkId,
  fingerprint: Schema.String,
  receivedAt: Schema.Finite,
  deadline: Deadline,
  retainUntil: Schema.Finite,
};

const twitch = {
  ...common,
  transport: Schema.Literal("twitch"),
  source: Schema.NullOr(ChatSource).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
};

const computation = {
  invocation: Invocation,
  broadcasterId: BroadcasterId,
  replyParentId: ReplyId,
};

const SavedDispatch = Dispatch.mapFields((fields) => ({
  ...fields,
  source: Schema.NullOr(ChatSource).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(null)),
  ),
}));

const plan = {
  plan: Schema.NonEmptyArray(SavedDispatch).check(Schema.isMaxLength(8)),
  cursor: Schema.Int,
};

const TwitchWork = Schema.Union([
  Schema.Struct({
    ...twitch,
    kind: Schema.Literal("accepted"),
    ...computation,
  }),
  Schema.Struct({
    ...twitch,
    kind: Schema.Literal("computing"),
    ...computation,
    claim: Claim,
  }),
  Schema.Struct({
    ...twitch,
    kind: Schema.Literal("ready"),
    ...plan,
    retryAt: Schema.Finite,
  }),
  Schema.Struct({
    ...twitch,
    kind: Schema.Literal("delivering"),
    ...plan,
    claim: Claim,
  }),
  Schema.Struct({
    ...twitch,
    kind: Schema.Literal("terminal"),
    outcome: Schema.Literals(["sent", "rejected", "ambiguous", "expired"]),
  }),
]);

const DiscordWork = Schema.Union([
  Schema.Struct({
    ...common,
    transport: Schema.Literal("discord"),
    kind: Schema.Literal("computing"),
    invocation: Invocation,
    claim: Claim,
  }),
  Schema.Struct({
    ...common,
    transport: Schema.Literal("discord"),
    kind: Schema.Literal("terminal"),
    response: DiscordResponse,
  }),
]);

export const Work = Schema.Union([TwitchWork, DiscordWork]);

export type Work = typeof Work.Type;

export const TenantState = Schema.Struct({
  tenant: Schema.NullOr(Schema.String),
  generation: Schema.Int,
  works: Schema.Record(Schema.String, Work),
});

/** The tenant fields shared by every work row. */
export const TenantMeta = Schema.Struct({
  tenant: TenantState.fields.tenant,
  generation: TenantState.fields.generation,
});

// oxlint-disable-next-line effecttsgo/unnecessary-typeof-type -- This captures the schema type before the public mapped alias; using that alias here is circular.
type Persisted = typeof TenantState.Type;

export type TenantState = {
  -readonly [K in keyof Persisted]: K extends "works"
    ? { -readonly [P in keyof Persisted[K]]: Persisted[K][P] }
    : Persisted[K];
};

export const emptyTenant = (): TenantState => ({
  tenant: null,
  generation: 0,
  works: {},
});

export const sameClaim = (a: Claim, b: Claim) =>
  a.generation === b.generation &&
  a.activation === b.activation &&
  a.until === b.until;

export function reclaim(state: TenantState, now: number) {
  for (const [id, work] of Rec.toEntries(state.works))
    if (work.retainUntil <= now) delete state.works[id];
}

export function fits(state: TenantState) {
  const works = Rec.values(state.works);
  const active = Arr.filter(works, (work) => work.kind !== "terminal");

  return (
    works.length <= tenantPolicy.retained &&
    Arr.every(
      ["twitch", "discord"] as const,
      (transport) =>
        Arr.filter(active, (work) => work.transport === transport).length <=
        tenantPolicy.active[transport],
    )
  );
}

export function nextAlarm(state: TenantState): Option.Option<number> {
  let next = Infinity;

  for (const work of Rec.values(state.works)) {
    next = Math.min(next, work.retainUntil);

    if (work.transport !== "twitch" || work.kind === "terminal") continue;

    const action = Match.value(work).pipe(
      Match.discriminatorsExhaustive("kind")({
        accepted: (work) => work.receivedAt,
        ready: (work) => work.retryAt,
        computing: (work) => work.claim.until,
        delivering: (work) => work.claim.until,
      }),
    );

    next = Math.min(next, action, work.deadline);
  }

  return Number.isFinite(next) ? Option.some(next) : Option.none();
}

export interface Store {
  readonly read: Effect.Effect<TenantState>;
  /** Replace works rather than mutating them: only replaced works are written. */
  readonly update: <A>(f: (state: TenantState) => A) => Effect.Effect<A>;
}

export class TenantStore extends Context.Service<TenantStore, Store>()(
  "@arctools/TenantStore",
) {}
