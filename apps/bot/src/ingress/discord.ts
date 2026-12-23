import { Suggestions, type Suggestion } from "@arctools/arc-data/autocomplete";
import { commandCatalog, type SlashOption } from "@arctools/commands/catalog";
import { bounded } from "@arctools/twitch/server";
import { digest } from "@arctools/utils/http";
import {
  focusedOption,
  response as interactionResponse,
} from "dfx/Helpers/interactions";
import {
  pipe,
  Cause,
  Clock,
  Effect,
  Match,
  Result,
  Schema,
  Option,
  Array as Arr,
  String as Str,
} from "effect";
import { Signature } from "effect/crypto";
import { type HttpServerRequest, HttpServerResponse } from "effect/http";

import { GuildId } from "../contracts.js";
import { discordResponse, friendlyFailure } from "../presentation.js";
import {
  DiscordReceipt,
  Invocation,
  TenantError,
  Tenants,
} from "../tenant/contracts.js";
import { tenantPolicy } from "../tenant/state.js";
import {
  decodeBody,
  IngressError,
  ingressPolicy,
  readBody,
  verifyDiscord,
  type IngressConfig,
} from "./authenticate.js";

const DiscordEnvelope = Schema.Struct({
  application_id: Schema.String,
  type: Schema.Int,
});

const DiscordCommand = Schema.Struct({
  application_id: Schema.String,
  id: DiscordReceipt.fields.id,
  type: Schema.Literal(2),
  context: Schema.Literal(0),
  guild_id: GuildId.check(Schema.isMaxLength(64)),
  member: Schema.Struct({ user: Schema.Struct({ id: bounded(64) }) }),
  authorizing_integration_owners: Schema.Struct({
    "0": GuildId.check(Schema.isMaxLength(64)),
  }),
  data: Schema.Struct({
    type: Schema.Literal(1),
    name: Schema.String,
    options: Schema.optional(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          type: Schema.Literal(3),
          value: Schema.String.check(Schema.isMaxLength(256)),
        }),
      ),
    ),
  }),
});

const DiscordAutocomplete = Schema.Struct({
  ...DiscordCommand.fields,
  type: Schema.Literal(4),
  data: Schema.Struct({
    type: Schema.Literal(1),
    name: Schema.String,
    options: Schema.optional(
      Schema.Array(
        Schema.Struct({
          name: Schema.String,
          type: Schema.Literal(3),
          value: Schema.String.check(Schema.isMaxLength(256)),
          focused: Schema.optional(Schema.Boolean),
        }),
      ),
    ),
  }),
});

const autocompleteReply = (choices: readonly Suggestion[] = []) =>
  HttpServerResponse.jsonUnsafe(
    interactionResponse({ type: 8, data: { choices: [...choices] } }),
    { headers: { "Cache-Control": "no-store" } },
  );

const privateReply = (text = friendlyFailure) =>
  HttpServerResponse.jsonUnsafe(discordResponse(text, true), {
    headers: { "Cache-Control": "no-store" },
  });

/** Handles one Discord interaction: a ping, an autocomplete query or a slash command. */
export const discordHandler = Effect.fnUntraced(function* (
  config: IngressConfig,
) {
  const tenants = yield* Tenants;
  const signatures = yield* Signature.Signature;
  const suggestions = yield* Suggestions;

  return Effect.fnUntraced(function* (
    request: HttpServerRequest.HttpServerRequest,
  ) {
    const bytes = yield* readBody(request);
    yield* verifyDiscord(
      request.headers,
      bytes,
      config.receivedAt,
      config.discordPublicKey,
    ).pipe(Effect.provideService(Signature.Signature, signatures));
    const header = yield* decodeBody(bytes, DiscordEnvelope);

    if (header.application_id !== config.identity.discordApplicationId)
      return privateReply(
        "This interaction belongs to a different application.",
      );

    if (header.type === 1) return HttpServerResponse.jsonUnsafe({ type: 1 });

    if (header.type === 4) {
      const decoded = yield* decodeBody(bytes, DiscordAutocomplete).pipe(
        Effect.result,
      );

      if (Result.isFailure(decoded)) return autocompleteReply();
      const value = decoded.success;

      if (value.guild_id !== value.authorizing_integration_owners["0"])
        return autocompleteReply();

      const definition = Arr.findFirst(
        commandCatalog,
        (entry) => entry.name === value.data.name,
      );

      if (Option.isNone(definition)) return autocompleteReply();
      const options = value.data.options ?? [];

      if (
        Arr.filter(options, (option) => option.focused === true).length !== 1 ||
        Arr.dedupe(Arr.map(options, (option) => option.name)).length !==
          options.length ||
        Arr.some(
          options,
          (option) =>
            !Arr.some<SlashOption>(
              definition.value.slashOptions,
              (expected) => expected.name === option.name,
            ),
        )
      )
        return autocompleteReply();

      const focused = focusedOption(value.data);

      if (Option.isNone(focused) || focused.value.type !== 3)
        return autocompleteReply();
      const field = focused.value;

      const option = Arr.findFirst<SlashOption>(
        definition.value.slashOptions,
        (entry) => entry.name === field.name,
      );

      if (Option.isNone(option) || !option.value.autocomplete)
        return autocompleteReply();
      const query = Str.trim(field.value);

      if (!query) return autocompleteReply();

      const remaining = Math.min(
        ingressPolicy.autocompleteMs,
        config.receivedAt +
          tenantPolicy.rpcMs -
          (yield* Clock.currentTimeMillis),
      );

      if (remaining <= 0) return autocompleteReply();

      return yield* suggestions.suggest(option.value.autocomplete, query).pipe(
        Effect.timeout(remaining),
        Effect.map((choices) => autocompleteReply(choices.slice(0, 25))),
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : Effect.succeed(autocompleteReply()),
        ),
      );
    }

    const command = yield* decodeBody(bytes, DiscordCommand).pipe(
      Effect.result,
    );

    if (Result.isFailure(command))
      return privateReply("Use a slash command from an installed server.");
    const value = command.success;

    if (value.guild_id !== value.authorizing_integration_owners["0"])
      return privateReply("Use a slash command from an installed server.");

    const definition = Arr.findFirst(
      commandCatalog,
      (entry) => entry.name === value.data.name,
    );

    if (Option.isNone(definition)) return privateReply("Command not found");
    const options = value.data.options ?? [];

    if (
      options.length !== definition.value.slashOptions.length ||
      Arr.some(
        options,
        (option) =>
          !Arr.some(
            definition.value.slashOptions,
            (expected: (typeof definition.value.slashOptions)[number]) =>
              !!(expected.name === option.name),
          ),
      ) ||
      pipe(
        options,
        Arr.map((option) => option.name),
        Arr.dedupe,
      ).length !== options.length
    )
      return privateReply("Invalid command options.");

    const invocation = yield* Schema.decodeEffect(Invocation)({
      command: definition.value.name,
      input: Arr.join(
        Arr.flatMap(
          definition.value.slashOptions,
          (option: (typeof definition.value.slashOptions)[number]) => {
            return Arr.findFirst(
              options,
              (entry) => entry.name === option.name,
            ).pipe(
              Option.map((entry) => Str.trim(entry.value)),
              Option.filter(Str.isNonEmpty),
              Option.toArray,
            );
          },
        ),
        " ",
      ),
    }).pipe(Effect.mapError(() => new IngressError({ status: 400 })));

    const receipt: DiscordReceipt = {
      id: value.id,
      guildId: value.guild_id,
      invocation,
      receivedAt: config.receivedAt,
      fingerprint: yield* digest(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
          value.id,
          value.guild_id,
          value.member.user.id,
          invocation,
        ]).pipe(Effect.orDie),
      ),
    };

    const remaining =
      config.receivedAt + tenantPolicy.rpcMs - (yield* Clock.currentTimeMillis);

    if (remaining <= 0)
      return HttpServerResponse.setHeaders(privateReply(), {
        "x-arc-command-fallback": "worker",
        "x-arc-command-code": "ingress-budget",
      });

    return yield* tenants.respondDiscord(receipt).pipe(
      Effect.timeout(remaining),
      Effect.map((reply) =>
        HttpServerResponse.jsonUnsafe(reply, {
          headers: { "Cache-Control": "no-store" },
        }),
      ),
      Effect.catchCause((cause) => {
        if (Cause.hasInterrupts(cause)) return Effect.interrupt;

        const code = Cause.findErrorOption(cause).pipe(
          Option.match({
            onNone: () => (Cause.hasDies(cause) ? "rpc-defect" : "rpc-failure"),
            onSome: (error) =>
              Match.value(error).pipe(
                Match.when(Schema.is(TenantError), (error) => error.code),
                Match.when(Cause.isTimeoutError, () => "rpc-timeout"),
                Match.orElse(() =>
                  Cause.hasDies(cause) ? "rpc-defect" : "rpc-failure",
                ),
              ),
          }),
        );

        return Effect.logWarning("Discord Worker fallback").pipe(
          Effect.annotateLogs({ phase: "worker-fallback", code }),
          Effect.as(
            HttpServerResponse.setHeaders(privateReply(), {
              "x-arc-command-fallback": "worker",
              "x-arc-command-code": code,
            }),
          ),
        );
      }),
    );
  });
});
