import * as Cloudflare from "@alchemy.run/cloudflare";
import { ArcData } from "@arctools/arc-data";
import { bindData } from "@arctools/arc-data/cloudflare";
import { executeCommand } from "@arctools/commands";
import {
  AttemptId,
  Deadline,
  AccountError,
  Dispatch,
  TwitchAccount,
} from "@arctools/twitch/server";
import { randomUUID as secureRandomUUID } from "@arctools/utils/http";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  Layer,
  pipe,
  Context,
  Cause,
  Clock,
  Deferred,
  Effect,
  Match,
  Option,
  Predicate,
  Result,
  Schema,
  Semaphore,
  Array as Arr,
  Record as Rec,
} from "effect";

import {
  DiscordResponse,
  discordResponse,
  encodedBytes,
  friendlyFailure,
  twitchParts,
} from "./presentation.js";
import {
  Admission,
  DiscordReceipt,
  TenantError,
  Tenants,
  TwitchReceipt,
} from "./tenant-contracts.js";
import {
  TenantBoundaryObserver,
  TenantDiagnostic,
  TenantTrace,
} from "./tenant-diagnostics.js";
import {
  type Claim,
  emptyTenant,
  fits,
  nextAlarm,
  reclaim,
  sameClaim,
  TenantMeta,
  TenantState,
  TenantStore,
  tenantPolicy,
  Work,
} from "./tenant-state.js";
import { bindAccount } from "./twitch.js";

type TwitchComputing = Extract<
  Work,
  { transport: "twitch"; kind: "computing" }
>;

type Delivering = Extract<Work, { kind: "delivering" }>;

const failure = () => discordResponse(friendlyFailure, true);

const base = (work: Work) => ({
  id: work.id,
  fingerprint: work.fingerprint,
  transport: work.transport,
  receivedAt: work.receivedAt,
  deadline: work.deadline,
  retainUntil: work.retainUntil,
});

const stopTwitch = (
  work: Extract<Work, { transport: "twitch" }>,
  outcome: "sent" | "rejected" | "ambiguous" | "expired",
): Work => ({
  ...base(work),
  source: work.source,
  transport: "twitch",
  kind: "terminal",
  outcome,
});

const stopDiscord = (
  work: Extract<Work, { transport: "discord" }>,
  response: DiscordResponse,
): Work => ({
  ...base(work),
  transport: "discord",
  kind: "terminal",
  response,
});

export const makeTenant = Effect.fnUntraced(function* (options: {
  readonly activation: string;
  readonly launch: (effect: Effect.Effect<void>) => Effect.Effect<void>;
}) {
  const store = yield* TenantStore;
  const data = yield* ArcData;
  const account = yield* TwitchAccount;

  const inFlight = new Map<
    string,
    { readonly claim: Claim; readonly done: Deferred.Deferred<void> }
  >();

  /** Discord requests this activation is answering, so a duplicate can wait for the answer. */
  const answering = new Map<string, Deferred.Deferred<void>>();

  const claim = (
    state: TenantState,
    now: number,
    deadline: number,
    duration: number,
  ): Claim => ({
    generation: ++state.generation,
    activation: options.activation,
    until: Math.min(deadline, now + duration),
  });

  const matches = (
    current: Work | undefined,
    captured: { readonly claim: Claim },
  ) =>
    Predicate.isNotUndefined(current) &&
    Predicate.hasProperty(current, "claim") &&
    sameClaim(current.claim, captured.claim);

  const decision = Effect.fnUntraced(function* (
    phase: TenantTrace["phase"],
    code: TenantTrace["code"],
  ) {
    (yield* TenantDiagnostic).decision(phase, code);
    yield* Effect.logInfo("Tenant response decision").pipe(
      Effect.annotateLogs({ phase, code, activation: options.activation }),
    );
  });

  const computeText = (work: Extract<Work, { kind: "computing" }>) =>
    executeCommand({
      ...work.invocation,
      deadline: work.transport === "discord" ? work.claim.until : work.deadline,
    }).pipe(
      Effect.provideService(ArcData, data),
      Effect.map((reply) => ({
        text: reply.text,
        failed: false,
        code: "success" as const,
      })),
      Effect.catch((error) =>
        Effect.succeed({
          text: error.message,
          failed: true,
          code: "command-error" as const,
        }),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterrupts(cause) && Cause.hasDies(cause),
        () =>
          Effect.logError("Command execution failed").pipe(
            Effect.annotateLogs({ phase: "command", code: "command-defect" }),
            Effect.as({
              text: friendlyFailure,
              failed: true,
              code: "command-defect" as const,
            }),
          ),
      ),
    );

  const dispatchWork = Effect.fnUntraced(function* (work: Delivering) {
    const payload = work.plan[work.cursor];

    if (!payload) return yield* Effect.die("Invalid delivery cursor");
    const now = yield* Clock.currentTimeMillis;

    if (payload.source === null || now >= work.deadline) {
      yield* store.update((state) => {
        if (matches(state.works[work.id], work))
          state.works[work.id] = stopTwitch(
            work,
            payload.source === null ? "rejected" : "expired",
          );
      });

      return;
    }

    const outcome = yield* account
      .dispatch({ ...payload, source: payload.source })
      .pipe(
        Effect.timeout(work.deadline - now),
        Effect.mapError(() => new AccountError({ code: "provider" })),
        Effect.result,
      );

    const completedAt = yield* Clock.currentTimeMillis;

    const again = yield* store.update((state) => {
      if (!matches(state.works[work.id], work)) return false;

      if (Result.isFailure(outcome)) {
        if (completedAt >= work.deadline)
          state.works[work.id] = stopTwitch(work, "expired");
        else
          state.works[work.id] = {
            ...work,
            claim: {
              ...work.claim,
              until: Math.min(work.deadline, completedAt + 250),
            },
          };

        return false;
      }

      const result = outcome.success;

      return Match.value(result).pipe(
        Match.discriminators("kind")({
          sent: () => {
            if (
              work.cursor + 1 < work.plan.length &&
              completedAt < work.deadline
            ) {
              state.works[work.id] = {
                ...base(work),
                source: work.source,
                transport: "twitch",
                kind: "ready",
                plan: work.plan,
                cursor: work.cursor + 1,
                retryAt: completedAt,
              };

              return true;
            }

            state.works[work.id] = stopTwitch(
              work,
              work.cursor + 1 === work.plan.length ? "sent" : "expired",
            );

            return false;
          },
          retryable: (result) => {
            if (completedAt < work.deadline && result.retryAt < work.deadline) {
              state.works[work.id] = {
                ...base(work),
                source: work.source,
                transport: "twitch",
                kind: "ready",
                plan: work.plan,
                cursor: work.cursor,
                retryAt: Math.max(completedAt, result.retryAt),
              };
            } else state.works[work.id] = stopTwitch(work, "expired");

            return false;
          },
        }),
        Match.whenOr(
          { kind: "rejected" },
          { kind: "ambiguous" },
          { kind: "expired" },
          (result) => {
            state.works[work.id] = stopTwitch(work, result.kind);

            return false;
          },
        ),
        Match.exhaustive,
      );
    });

    if (again) yield* run(work.id);
  });

  const deliver = Effect.fnUntraced(function* (work: Delivering) {
    const done = yield* Deferred.make<void>();
    const pending = { claim: work.claim, done };
    inFlight.set(work.id, pending);
    yield* dispatchWork(work).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (inFlight.get(work.id) === pending) inFlight.delete(work.id);
        }).pipe(Effect.andThen(Deferred.succeed(done, undefined))),
      ),
    );
  });

  const computeTwitch = Effect.fnUntraced(function* (work: TwitchComputing) {
    const reply = yield* computeText(work);
    const now = yield* Clock.currentTimeMillis;

    const proceed = yield* store.update((state) => {
      if (!matches(state.works[work.id], work)) return false;

      if (now >= work.deadline) {
        state.works[work.id] = stopTwitch(work, "expired");

        return false;
      }

      if (now >= work.claim.until) return false;

      let plan = Arr.map(twitchParts(reply.text), (text, index) => ({
        attemptId: AttemptId.make(`${work.id}:${index}`),
        source: work.source,
        broadcasterId: work.broadcasterId,
        replyParentId: work.replyParentId,
        text,
        deadline: work.deadline,
      }));

      if (encodedBytes(plan) > tenantPolicy.reservation - 512)
        plan = [
          {
            attemptId: AttemptId.make(`${work.id}:0`),
            source: work.source,
            broadcasterId: work.broadcasterId,
            replyParentId: work.replyParentId,
            text:
              twitchParts(
                "That result is too long to send. Please try a more specific search.",
              )[0] ?? friendlyFailure,
            deadline: work.deadline,
          },
        ];

      // oxlint-disable-next-line effecttsgo/schema-sync -- The atomic state-update callback must validate its plan synchronously before committing.
      const validPlan = Schema.decodeUnknownSync(
        Schema.NonEmptyArray(Dispatch),
      )(plan);

      state.works[work.id] = {
        ...base(work),
        source: work.source,
        transport: "twitch",
        kind: "ready",
        plan: validPlan,
        cursor: 0,
        retryAt: now,
      };

      return true;
    });

    if (proceed) yield* run(work.id);
  });

  const run = Effect.fnUntraced(function* (id: string): Effect.fn.Return<void> {
    const now = yield* Clock.currentTimeMillis;

    const action = yield* store.update(
      (
        state,
      ):
        | TwitchComputing
        | Delivering
        | {
            readonly kind: "joining";
            readonly done: Deferred.Deferred<void>;
            readonly deadline: number;
          }
        | null => {
        const work = state.works[id];

        if (!work || work.transport !== "twitch" || work.kind === "terminal")
          return null;

        if (!work.source || now >= work.deadline) {
          state.works[id] = stopTwitch(
            work,
            work.source ? "expired" : "rejected",
          );

          return null;
        }

        return Match.value(work).pipe(
          Match.discriminators("kind")({
            ready: (work) => {
              if (now < work.retryAt) return null;

              const next: Delivering = {
                ...base(work),
                source: work.source,
                transport: "twitch",
                kind: "delivering",
                plan: work.plan,
                cursor: work.cursor,
                claim: claim(
                  state,
                  now,
                  work.deadline,
                  tenantPolicy.deliveryLeaseMs,
                ),
              };

              state.works[id] = next;

              return next;
            },
            delivering: (work) => {
              if (
                work.claim.activation === options.activation &&
                now < work.claim.until
              )
                return null;
              const pending = inFlight.get(id);

              if (pending && sameClaim(work.claim, pending.claim))
                return {
                  kind: "joining",
                  done: pending.done,
                  deadline: work.deadline,
                } satisfies {
                  readonly kind: "joining";
                  readonly done: Deferred.Deferred<void>;
                  readonly deadline: number;
                };

              const next: Delivering = {
                ...work,
                claim: claim(
                  state,
                  now,
                  work.deadline,
                  tenantPolicy.deliveryLeaseMs,
                ),
              };

              state.works[id] = next;

              return next;
            },
          }),
          Match.whenOr({ kind: "computing" }, { kind: "accepted" }, (work) => {
            if (
              work.kind === "computing" &&
              work.claim.activation === options.activation &&
              now < work.claim.until
            )
              return null;

            const next: TwitchComputing = {
              ...work,
              kind: "computing",
              claim: claim(state, now, work.deadline, tenantPolicy.leaseMs),
            };

            state.works[id] = next;

            return next;
          }),
          Match.exhaustive,
        );
      },
    );

    yield* Match.value(action).pipe(
      Match.when(Predicate.isNullish, () => Effect.void),
      Match.discriminatorsExhaustive("kind")({
        computing: computeTwitch,
        delivering: deliver,
        joining: Effect.fnUntraced(function* (action) {
          yield* Deferred.await(action.done).pipe(
            Effect.timeout(Math.max(1, action.deadline - now)),
            Effect.ignore,
          );
          yield* run(id);
        }),
      }),
    );
  });

  const admit = Effect.fnUntraced(function* (
    receipt: TwitchReceipt | DiscordReceipt,
    transport: "twitch" | "discord",
  ) {
    const now = yield* Clock.currentTimeMillis;

    const result = yield* store.update((state) => {
      reclaim(state, now);

      for (const [id, work] of Rec.toEntries(state.works))
        if (
          work.transport === "discord" &&
          work.kind === "computing" &&
          (work.claim.activation !== options.activation ||
            now >= work.claim.until)
        )
          state.works[id] = stopDiscord(work, failure());

      const tenant = Predicate.hasProperty(receipt, "broadcasterId")
        ? `twitch:${receipt.broadcasterId}`
        : `discord:${receipt.guildId}`;

      if (Predicate.isNotNull(state.tenant) && state.tenant !== tenant)
        return { kind: "input" } as const;

      const previous = Rec.has(state.works, receipt.id)
        ? state.works[receipt.id]
        : undefined;

      if (previous)
        return previous.fingerprint === receipt.fingerprint
          ? ({ kind: "duplicate", work: previous } as const)
          : ({ kind: "conflict" } as const);

      const deadline = Deadline.make(
        receipt.receivedAt + (transport === "twitch" ? 10_000 : 3000),
      );

      if (now >= deadline) return { kind: "input" } as const;

      const shared = {
        id: receipt.id,
        fingerprint: receipt.fingerprint,
        receivedAt: receipt.receivedAt,
        deadline,
        retainUntil: deadline + tenantPolicy.retentionMs,
      };

      const work: Work = Predicate.hasProperty(receipt, "broadcasterId")
        ? {
            ...shared,
            transport: "twitch",
            kind: "computing",
            invocation: receipt.invocation,
            source: receipt.source,
            broadcasterId: receipt.broadcasterId,
            replyParentId: receipt.replyParentId,
            claim: claim(state, now, deadline, tenantPolicy.leaseMs),
          }
        : {
            ...shared,
            transport: "discord",
            kind: "computing",
            invocation: receipt.invocation,
            claim: claim(
              state,
              now,
              receipt.receivedAt + tenantPolicy.computeMs,
              tenantPolicy.computeMs,
            ),
          };

      state.works[receipt.id] = work;

      if (!fits(state)) {
        delete state.works[receipt.id];

        return { kind: "capacity" } as const;
      }

      state.tenant = tenant;

      return { kind: "accepted", work } as const;
    });

    const trace: TenantTrace = {
      phase: "admission",
      code: result.kind,
      admissionDeltaMs: now - receipt.receivedAt,
      cutoff:
        result.kind === "accepted" || result.kind === "duplicate"
          ? result.work.deadline
          : receipt.receivedAt + (transport === "twitch" ? 10000 : 3000),
      activation: options.activation,
    };

    (yield* TenantDiagnostic).admission(trace);
    yield* Effect.logInfo("Tenant admission decision").pipe(
      Effect.annotateLogs(trace),
    );

    return result;
  });

  const acceptTwitch = Effect.fn("Tenant.acceptTwitch")(function* (
    input: TwitchReceipt,
  ) {
    const receipt = yield* Schema.decodeEffect(TwitchReceipt)(input).pipe(
      Effect.mapError(() => new TenantError({ code: "input" })),
    );

    const result = yield* admit(receipt, "twitch");

    if (result.kind !== "accepted" && result.kind !== "duplicate")
      return yield* new TenantError({ code: result.kind });

    if (
      result.kind === "accepted" &&
      result.work.transport === "twitch" &&
      result.work.kind === "computing"
    )
      yield* options.launch(computeTwitch(result.work));

    return { kind: result.kind } satisfies Admission;
  });

  const answerDiscord = Effect.fnUntraced(function* (
    work: Extract<Work, { transport: "discord"; kind: "computing" }>,
  ) {
    const reply = yield* computeText(work);
    const now = yield* Clock.currentTimeMillis;

    return yield* store.update((state) => {
      const latest = state.works[work.id];

      if (latest?.transport === "discord" && latest.kind === "terminal")
        return { response: latest.response, code: "recorded" as const };

      if (!matches(latest, work)) return null;

      const response =
        now >= work.claim.until
          ? failure()
          : discordResponse(reply.text, reply.failed);

      state.works[work.id] = stopDiscord(work, response);

      return {
        response,
        code: now >= work.claim.until ? ("timeout" as const) : reply.code,
      };
    });
  });

  /** Waits for the answer in progress. An unknown owner means it is just starting or was interrupted. */
  const awaitAnswer = (id: string, remaining: number) =>
    Option.fromNullishOr(answering.get(id)).pipe(
      Option.match({
        onNone: () => Effect.sleep(25),
        onSome: (answered) =>
          Deferred.await(answered).pipe(
            Effect.timeoutOption(Math.max(1, remaining)),
            Effect.asVoid,
          ),
      }),
    );

  const respondDiscord = Effect.fn("Tenant.respondDiscord")(function* (
    input: DiscordReceipt,
  ) {
    const receipt = yield* Schema.decodeEffect(DiscordReceipt)(input).pipe(
      Effect.mapError(() => new TenantError({ code: "input" })),
    );

    const result = yield* admit(receipt, "discord");

    if (result.kind !== "accepted" && result.kind !== "duplicate")
      return yield* new TenantError({ code: result.kind });
    const work = result.work;

    if (work.transport !== "discord")
      return yield* new TenantError({ code: "conflict" });

    if (work.kind === "terminal") {
      yield* decision("committed", "recorded");

      return work.response;
    }

    if (result.kind === "accepted") {
      const answered = yield* Deferred.make<void>();
      answering.set(work.id, answered);

      const committed = yield* answerDiscord(work).pipe(
        Effect.ensuring(
          Effect.sync(() => answering.delete(work.id)).pipe(
            Effect.andThen(Deferred.succeed(answered, undefined)),
          ),
        ),
      );

      if (committed) {
        yield* decision("committed", committed.code);

        return committed.response;
      }
    }

    for (let reads = 0; reads < 100; reads++) {
      const now = yield* Clock.currentTimeMillis;
      const current = (yield* store.read).works[work.id];

      if (!current || current.transport !== "discord") {
        yield* decision("uncommitted", "missing");

        return failure();
      }

      if (current.kind === "terminal") {
        yield* decision("committed", "recorded");

        return current.response;
      }

      let response: DiscordResponse | null = null;

      if (
        current.claim.activation !== options.activation ||
        now >= current.claim.until
      ) {
        response = yield* store.update((state) => {
          const latest = state.works[work.id];

          if (!latest || latest.transport !== "discord") return failure();

          if (latest.kind === "terminal") return latest.response;

          if (
            latest.claim.activation === options.activation &&
            now < latest.claim.until
          )
            return null;
          const response = failure();
          state.works[work.id] = stopDiscord(latest, response);

          return response;
        });
      }

      if (response) {
        yield* decision(
          "committed",
          current.claim.activation !== options.activation
            ? "interrupted"
            : "timeout",
        );

        return response;
      }

      yield* awaitAnswer(work.id, current.claim.until - now);
    }

    yield* decision("uncommitted", "wait-limit");

    return failure();
  });

  const recover = Effect.fn("Tenant.recover")(function* () {
    const now = yield* Clock.currentTimeMillis;

    const ids = yield* store.update((state) => {
      reclaim(state, now);

      return Arr.map(
        Arr.filter(
          Rec.values(state.works),
          (work) =>
            !!(
              work.transport === "twitch" &&
              work.kind !== "terminal" &&
              (now >= work.deadline ||
                work.kind === "accepted" ||
                (work.kind === "ready"
                  ? now >= work.retryAt
                  : work.claim.activation !== options.activation ||
                    now >= work.claim.until))
            ),
        ).slice(0, 4),
        (work) => work.id,
      );
    });

    yield* Effect.forEach(ids, run, { concurrency: 4, discard: true });
  });

  return { acceptTwitch, respondDiscord, recover };
});

type NativeStorage = Cloudflare.DurableObjectState["Service"]["storage"];

export type TenantStorage = Pick<
  NativeStorage,
  "deleteAll" | "getAlarm" | "setAlarm" | "deleteAlarm"
> & {
  readonly delete: (
    keys: string[],
  ) => Effect.Effect<number, never, RuntimeContext>;
  readonly list: (options: {
    readonly prefix: string;
  }) => Effect.Effect<Map<string, unknown>, never, RuntimeContext>;
  readonly get: (key: string) => Effect.Effect<unknown, never, RuntimeContext>;
  readonly put: <A>(
    key: string,
    value: A,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly transaction: <A, R>(
    effect: Effect.Effect<A, never, R>,
  ) => Effect.Effect<
    A,
    Cloudflare.DurableObjectStorageError,
    R | RuntimeContext
  >;
};

const tenantKeys = {
  /** The single record used before works had their own rows. */
  legacy: "tenant:v1",
  meta: "tenant:meta",
  work: "tenant:work:",
} as const;

/** The most keys Durable Object storage deletes in one call. */
const deleteBatch = 128;

/** Reads the stored tenant. A legacy record wins over rows, which a rollback would leave behind it. */
export const loadTenant = Effect.fnUntraced(function* (
  storage: Pick<TenantStorage, "get" | "list">,
) {
  const legacy = yield* Schema.decodeUnknownEffect(
    Schema.UndefinedOr(TenantState),
  )(yield* storage.get(tenantKeys.legacy));

  const meta = yield* Schema.decodeUnknownEffect(
    Schema.UndefinedOr(TenantMeta),
  )(yield* storage.get(tenantKeys.meta));

  const stored = yield* storage.list({ prefix: tenantKeys.work });

  const rows: TenantState["works"] = yield* Effect.forEach(
    [...stored.values()],
    (row) => Schema.decodeUnknownEffect(Work)(row),
  ).pipe(Effect.map(Rec.fromIterableBy((work) => work.id)));

  const state: TenantState = {
    tenant: legacy?.tenant ?? meta?.tenant ?? null,
    generation: Math.max(legacy?.generation ?? 0, meta?.generation ?? 0),
    works: { ...rows, ...legacy?.works },
  };

  return { state, rows, legacy: Predicate.isNotUndefined(legacy) };
}, Effect.orDie);

type LoadedTenant = Effect.Success<ReturnType<typeof loadTenant>>;

const saveTenant = Effect.fnUntraced(function* (
  storage: TenantStorage,
  loaded: LoadedTenant,
  next: TenantState,
) {
  for (const [id, work] of Rec.toEntries(next.works)) {
    if (work === loaded.rows[id]) continue;
    const row = yield* Schema.encodeEffect(Work)(work).pipe(Effect.orDie);

    if (encodedBytes(row) > tenantPolicy.rowBytes)
      return yield* Effect.die("Tenant work is too large");
    yield* storage.put(`${tenantKeys.work}${id}`, row);
  }

  const removed = pipe(
    Rec.keys(loaded.rows),
    Arr.filter((id) => !Rec.has(next.works, id)),
    Arr.map((id) => `${tenantKeys.work}${id}`),
  );

  yield* Effect.forEach(
    Arr.chunksOf(removed, deleteBatch),
    (keys) => storage.delete(keys),
    { discard: true },
  );

  if (
    loaded.legacy ||
    next.tenant !== loaded.state.tenant ||
    next.generation !== loaded.state.generation
  )
    yield* storage.put(tenantKeys.meta, {
      tenant: next.tenant,
      generation: next.generation,
    } satisfies typeof TenantMeta.Type);

  if (loaded.legacy) yield* storage.delete([tenantKeys.legacy]);

  const alarm = Option.getOrNull(nextAlarm(next));

  if ((yield* storage.getAlarm()) !== alarm)
    yield* Predicate.isNull(alarm)
      ? storage.deleteAlarm()
      : storage.setAlarm(alarm);
});

/**
 * Stores each work in its own row and keeps the decoded tenant in memory, so a
 * step writes only what it changed. One activation owns the storage at a time;
 * any failed write drops the memory and the next step reloads.
 */
export const makeTenantStorage = Effect.fnUntraced(function* (
  storage: TenantStorage,
) {
  const runtime = yield* RuntimeContext;
  const writes = yield* Semaphore.make(1);
  let memory = Option.none<LoadedTenant>();

  const load = Effect.suspend(() =>
    Option.match(memory, {
      onNone: () => loadTenant(storage),
      onSome: Effect.succeed,
    }),
  );

  const loadForRead = load.pipe(
    Effect.tap((loaded) =>
      Effect.sync(() => {
        memory = Option.some(loaded);
      }),
    ),
    (effect) => writes.withPermit(effect),
  );

  return TenantStore.of({
    read: Effect.suspend(() =>
      Option.match(memory, {
        onNone: () => loadForRead,
        onSome: Effect.succeed,
      }),
    ).pipe(
      Effect.map((loaded) => loaded.state),
      Effect.provideService(RuntimeContext, runtime),
    ),
    update: (f) =>
      storage
        .transaction(
          Effect.gen(function* () {
            const loaded = yield* load;

            const next: TenantState = {
              ...loaded.state,
              works: { ...loaded.state.works },
            };

            const result = f(next);

            if (Rec.keys(next.works).length === 0) {
              yield* storage.setAlarm((yield* Clock.currentTimeMillis) + 1000);

              return { result, next: emptyTenant(), empty: true };
            }

            yield* saveTenant(storage, loaded, next);

            return { result, next, empty: false };
          }),
        )
        .pipe(
          Effect.tap(({ empty }) =>
            empty ? storage.deleteAll() : Effect.void,
          ),
          Effect.tap(({ next }) =>
            Effect.sync(() => {
              memory = Option.some({
                state: next,
                rows: next.works,
                legacy: false,
              });
            }),
          ),
          Effect.onError(() =>
            Effect.sync(() => {
              memory = Option.none();
            }),
          ),
          Effect.map(({ result }) => result),
          (effect) => writes.withPermit(effect),
          Effect.provideService(RuntimeContext, runtime),
          Effect.orDie,
        ),
  });
});

export class TenantDO extends Cloudflare.DurableObject<TenantDO>()(
  "Tenant",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;
    const dataClient = yield* bindData;
    const accountClient = yield* bindAccount;

    // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
    return Effect.gen(function* () {
      const data = yield* dataClient;
      const account = yield* accountClient;
      const runtime = yield* RuntimeContext;

      const store = yield* makeTenantStorage(state.storage);

      const activation = yield* secureRandomUUID;

      const tenant = yield* makeTenant({
        activation,
        launch: (effect) =>
          state
            .waitUntil(effect)
            .pipe(Effect.provideService(RuntimeContext, runtime)),
      }).pipe(
        Effect.provideService(TenantStore, store),
        Effect.provideService(ArcData, data),
        Effect.provideService(TwitchAccount, account),
      );

      const reply = Effect.fnUntraced(function* <A>(
        input: TwitchReceipt | DiscordReceipt,
        effect: Effect.Effect<A, TenantError>,
      ) {
        let trace: TenantTrace = {
          phase: "uncommitted",
          code: "rpc-entry",
          admissionDeltaMs: (yield* Clock.currentTimeMillis) - input.receivedAt,
          cutoff:
            input.receivedAt +
            (Predicate.hasProperty(input, "guildId") ? 3000 : 10000),
          activation,
        };

        const value = yield* effect.pipe(
          Effect.match({
            onSuccess: (value) => ({ kind: "success", value }) as const,
            onFailure: (error) =>
              ({ kind: "failure", code: error.code }) as const,
          }),
          Effect.provideService(TenantDiagnostic, {
            admission: (value) => {
              trace = value;
            },
            decision: (phase, code) => {
              trace = { ...trace, phase, code };
            },
          }),
        );

        return { ...value, trace };
      });

      return {
        acceptTwitch: (receipt: TwitchReceipt) =>
          reply(receipt, tenant.acceptTwitch(receipt)),
        respondDiscord: (receipt: DiscordReceipt) =>
          reply(receipt, tenant.respondDiscord(receipt)),
        alarm: () => tenant.recover(),
      };
    });
  }),
) {}

export const bindTenants = Effect.gen(function* () {
  const objects = yield* TenantDO;

  // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy requires a deferred Effect from this first initialization or binding stage.
  return Effect.gen(function* () {
    const runtime = yield* RuntimeContext;
    const observer = yield* TenantBoundaryObserver;

    const decode = Effect.fnUntraced(function* <A, I, E>(
      invoke: () => Effect.Effect<unknown, E, RuntimeContext>,
      schema: Schema.Codec<A, I>,
    ) {
      observer.lookup();
      const effect = invoke();
      observer.rpc();

      const raw = yield* effect.pipe(
        Effect.provideService(RuntimeContext, runtime),
        Effect.mapError(() => new TenantError({ code: "unavailable" })),
      );

      const response = yield* Schema.decodeUnknownEffect(
        Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("success"),
            value: schema,
            trace: TenantTrace,
          }),
          Schema.Struct({
            kind: Schema.Literal("failure"),
            code: TenantError.fields.code,
            trace: TenantTrace,
          }),
        ]),
      )(raw).pipe(
        Effect.mapError(() => new TenantError({ code: "unavailable" })),
      );

      observer.result(response.trace);

      if (response.kind === "failure")
        return yield* new TenantError({ code: response.code });

      return response.value;
    });

    return Tenants.of({
      acceptTwitch: (receipt) =>
        decode(
          () =>
            objects
              .getByName(`twitch:${receipt.broadcasterId}`)
              .acceptTwitch(receipt),
          Admission,
        ),
      respondDiscord: (receipt) =>
        decode(
          () =>
            objects
              .getByName(`discord:${receipt.guildId}`)
              .respondDiscord(receipt),
          DiscordResponse,
        ),
    });
  });
});

export class TenantService extends Context.Service<
  TenantService,
  Effect.Success<ReturnType<typeof makeTenant>>
>()("@arctools/TenantService") {}

export const tenantServiceLayer = (options: Parameters<typeof makeTenant>[0]) =>
  Layer.effect(TenantService, makeTenant(options));

export const tenantStorageLayer = (storage: TenantStorage) =>
  Layer.effect(TenantStore, makeTenantStorage(storage));
