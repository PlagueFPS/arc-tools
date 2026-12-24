import { Schema } from "effect";

const identifier = Schema.NonEmptyString;

export const GuildId = identifier.pipe(Schema.brand("GuildId"));

export const WorkId = identifier.pipe(Schema.brand("WorkId"));

export type GuildId = typeof GuildId.Type;

export type WorkId = typeof WorkId.Type;
