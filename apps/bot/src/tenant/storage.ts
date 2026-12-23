import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  Layer,
  pipe,
  Clock,
  Effect,
  Option,
  Predicate,
  Schema,
  Semaphore,
  Array as Arr,
  Record as Rec,
} from "effect";

import { encodedBytes } from "../presentation.js";
import {
  emptyTenant,
  nextAlarm,
  TenantMeta,
  TenantState,
  TenantStore,
  tenantPolicy,
  Work,
} from "./state.js";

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

export const tenantStorageLayer = (storage: TenantStorage) =>
  Layer.effect(TenantStore, makeTenantStorage(storage));
