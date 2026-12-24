import { CommandExecution } from "@arctools/commands/schemas";
import {
  BroadcasterId,
  ChatSource,
  Deadline,
  ReplyId,
} from "@arctools/twitch/server";
import { Context, type Effect, Predicate, Schema } from "effect";

import { GuildId, WorkId } from "../contracts.js";
import type { DiscordResponse } from "../presentation.js";

export const Invocation = Schema.Struct({
  command: CommandExecution.fields.command,
  input: CommandExecution.fields.input,
});

const receipt = {
  id: WorkId.check(
    Schema.isMaxLength(128),
    Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/),
  ),
  fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  receivedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  invocation: Invocation,
};

export const TwitchReceipt = Schema.Struct({
  ...receipt,
  broadcasterId: BroadcasterId.check(Schema.isMaxLength(64)),
  source: ChatSource,
  replyParentId: ReplyId,
});

export type TwitchReceipt = typeof TwitchReceipt.Type;

export const DiscordReceipt = Schema.Struct({ ...receipt, guildId: GuildId });

export type DiscordReceipt = typeof DiscordReceipt.Type;

type Receipt = TwitchReceipt | DiscordReceipt;

const isTwitch = (receipt: Receipt): receipt is TwitchReceipt =>
  Predicate.hasProperty(receipt, "broadcasterId");

/** The Durable Object that owns this command: one per Twitch channel or Discord server. */
export const tenantName = (receipt: Receipt) =>
  isTwitch(receipt)
    ? `twitch:${receipt.broadcasterId}`
    : `discord:${receipt.guildId}`;

/** How long a command may take. Discord drops an interaction not answered in three seconds. */
const replyMs = { twitch: 10_000, discord: 3_000 } as const;

/** When the reply to this command stops being useful. */
export const replyDeadline = (receipt: Receipt) =>
  Deadline.make(
    receipt.receivedAt + (isTwitch(receipt) ? replyMs.twitch : replyMs.discord),
  );

export const Admission = Schema.Struct({
  kind: Schema.Literals(["accepted", "duplicate"]),
});

export type Admission = typeof Admission.Type;

export class TenantError extends Schema.TaggedError<
  TenantError,
  { readonly brand: unique symbol }
>()("TenantError", {
  code: Schema.Literals(["input", "conflict", "capacity", "unavailable"]),
}) {}

export interface TenantService {
  readonly acceptTwitch: (
    receipt: TwitchReceipt,
  ) => Effect.Effect<Admission, TenantError>;
  readonly respondDiscord: (
    receipt: DiscordReceipt,
  ) => Effect.Effect<DiscordResponse, TenantError>;
}

export class Tenants extends Context.Service<Tenants, TenantService>()(
  "@arctools/Tenants",
) {}
