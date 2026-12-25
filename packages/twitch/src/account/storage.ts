import * as Cloudflare from "@alchemy.run/cloudflare";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  Array as Arr,
  Effect,
  Equal,
  Layer,
  Option,
  Record as Rec,
  Schema,
  Semaphore,
  String as Str,
} from "effect";

import {
  AccountState,
  AccountStore,
  ChannelRecord,
  draft,
  emptyState,
  joinDirectory,
  nextAlarm,
  nextCleanup,
  nextRecovery,
  SharedAccount,
  splitAccount,
} from "./state.js";

type NativeStorage = Cloudflare.DurableObjectState["Service"]["storage"];

export type AccountStorage = Pick<
  NativeStorage,
  "getAlarm" | "setAlarm" | "deleteAlarm"
> & {
  readonly put: <A>(
    key: string,
    value: A,
  ) => Effect.Effect<void, never, RuntimeContext>;
  readonly list: (options: {
    prefix: string;
  }) => Effect.Effect<Map<string, unknown>, never, RuntimeContext>;
  readonly delete: (
    key: string,
  ) => Effect.Effect<boolean, never, RuntimeContext>;
  readonly transaction: <A, R>(
    effect: Effect.Effect<A, never, R>,
  ) => Effect.Effect<
    A,
    Cloudflare.DurableObjectStorageError,
    R | RuntimeContext
  >;
};

/** Everything the account stores is listed at once with this prefix. */
const accountPrefix = "account:";

const accountKeys = {
  shared: "account:shared:v1",
  oauth: "account:oauth:v1",
  attempts: "account:attempts:v1",
  enrollments: "account:enrollments:v1",
} as const;

const accountPrefixes = {
  channel: "account:channel:v1/",
  tombstone: "account:tombstone:v1/",
  left: "account:left:v1/",
  session: "account:session:v1/",
  grant: "account:grant:v1/",
} as const;

/**
 * Grants kept in the shared record, where every release looks for them. Each
 * later one has its own record, so channels cannot fill the shared one.
 */
const maxSharedGrants = 1_000;

const maxRecordBytes = 120 * 1024;

const { oauth, attempts, enrollments, revoked, grants } = AccountState.fields;

/** The account in memory, and the value of every stored record it came from. */
type LoadedAccount = {
  readonly state: AccountState;
  readonly records: ReadonlyMap<string, unknown>;
};

/** What storage holds: keys it was listed with, and values not yet parsed. */
type StoredRecords = ReadonlyMap<string, unknown>;

const parseRecord = <A, I>(
  stored: StoredRecords,
  key: string,
  schema: Schema.Codec<A, I>,
) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(
    stored.get(key),
  ).pipe(Effect.orDie);

/**
 * Reads the records of one collection, whose keys end in an ID. A record that
 * cannot be read is reported and left out, so it only affects the channel it
 * belongs to. It stays stored until a new record for that ID replaces it.
 */
const parseCollection = <A, I>(
  stored: StoredRecords,
  prefix: string,
  schema: Schema.Codec<A, I>,
  belongs: (value: A, id: string) => boolean = () => true,
) =>
  Effect.forEach(
    Arr.filter([...stored.keys()], (key) => Str.startsWith(prefix)(key)),
    (key) =>
      Effect.gen(function* () {
        const id = decodeURIComponent(Str.slice(prefix.length)(key));

        if (key !== prefix + encodeURIComponent(id))
          return yield* Effect.die("Noncanonical account record key");
        const value = yield* parseRecord(stored, key, schema);

        if (!belongs(value, id))
          return yield* Effect.die("Account record under another key");

        return { key, id, value };
      }).pipe(
        Effect.asSome,
        Effect.catchDefect(() =>
          Effect.logError("Account record could not be read").pipe(
            Effect.annotateLogs({
              // A session is a credential digest, so its key stays out of the logs.
              record:
                prefix === accountPrefixes.left ||
                prefix === accountPrefixes.session
                  ? prefix
                  : key,
            }),
            Effect.as(Option.none()),
          ),
        ),
      ),
  ).pipe(Effect.map(Arr.getSomes));

const loadAccount = Effect.fnUntraced(function* (
  storage: Pick<AccountStorage, "list">,
): Effect.fn.Return<LoadedAccount, never, RuntimeContext> {
  const stored = yield* storage.list({ prefix: accountPrefix });

  if (!stored.has(accountKeys.shared)) {
    const known = [...Rec.values(accountKeys), ...Rec.values(accountPrefixes)];

    if (
      Arr.some([...stored.keys()], (key) =>
        Arr.some(known, (start) => Str.startsWith(start)(key)),
      )
    )
      return yield* Effect.die("Incomplete keyed account storage");

    return { state: emptyState(""), records: new Map() };
  }

  const single = {
    shared: yield* parseRecord(stored, accountKeys.shared, SharedAccount),
    oauth: yield* parseRecord(stored, accountKeys.oauth, oauth),
    attempts: yield* parseRecord(stored, accountKeys.attempts, attempts),
    enrollments: yield* parseRecord(
      stored,
      accountKeys.enrollments,
      enrollments,
    ),
  };

  const channels = yield* parseCollection(
    stored,
    accountPrefixes.channel,
    ChannelRecord,
    ({ configured, public: members }, id) =>
      Arr.every([...configured, ...members], ({ member }) => member.id === id),
  );

  const tombstones = yield* parseCollection(
    stored,
    accountPrefixes.tombstone,
    revoked.value,
  );

  const left = yield* parseCollection(
    stored,
    accountPrefixes.left,
    enrollments.value,
    ({ session, phase }, id) => session === id && phase.kind === "left",
  );

  const sessions = yield* parseCollection(
    stored,
    accountPrefixes.session,
    enrollments.value,
    ({ session, phase }, id) =>
      session === id && (phase.kind === "member" || phase.kind === "failed"),
  );

  const moreGrants = yield* parseCollection(
    stored,
    accountPrefixes.grant,
    grants.value,
  );

  const state = joinDirectory({
    ...single,
    shared: {
      ...single.shared,
      // Shared grants come first to keep their place, and last to win.
      grants: {
        ...single.shared.grants,
        ...Rec.fromEntries(Arr.map(moreGrants, ({ id, value }) => [id, value])),
        ...single.shared.grants,
      },
    },
    channels: new Map(Arr.map(channels, ({ id, value }) => [id, value])),
    revoked: Rec.fromEntries(
      Arr.map(tombstones, ({ id, value }) => [id, value]),
    ),
    enrollments: [
      ...single.enrollments,
      ...Arr.map([...sessions, ...left], ({ value }) => value),
    ],
  });

  return {
    state,
    records: new Map<string, unknown>([
      [accountKeys.shared, single.shared],
      [accountKeys.oauth, single.oauth],
      [accountKeys.attempts, single.attempts],
      [accountKeys.enrollments, single.enrollments],
      ...Arr.map(
        [...channels, ...tombstones, ...left, ...sessions, ...moreGrants],
        ({ key, value }) => [key, value] as const,
      ),
    ]),
  };
});

const accountRecord = <A, I>(schema: Schema.Codec<A, I>, value: A) => ({
  value,
  encoded: Schema.encodeEffect(schema)(value).pipe(Effect.orDie),
});

/** Every record that stores this account, by its key. */
const accountRecords = (state: AccountState) => {
  const directory = splitAccount(state);

  const sharedGrants = Rec.toEntries(directory.shared.grants);
  const moreGrants = sharedGrants.splice(maxSharedGrants);

  // Only sign-ins still in progress share a record, because their number is limited.
  const isUnfinished = ({ phase }: (typeof state.enrollments)[number]) =>
    phase.kind === "pending" || phase.kind === "exchanging";

  const records = new Map<
    string,
    { readonly value: unknown; readonly encoded: Effect.Effect<unknown> }
  >([
    [
      accountKeys.shared,
      accountRecord(SharedAccount, {
        ...directory.shared,
        grants: Rec.fromEntries(sharedGrants),
      }),
    ],
    [accountKeys.oauth, accountRecord(oauth, directory.oauth)],
    [accountKeys.attempts, accountRecord(attempts, directory.attempts)],
    [
      accountKeys.enrollments,
      accountRecord(
        enrollments,
        Arr.filter(directory.enrollments, isUnfinished),
      ),
    ],
  ]);

  for (const entry of Arr.filter(
    directory.enrollments,
    (entry) => !isUnfinished(entry),
  ))
    records.set(
      accountPrefixes[entry.phase.kind === "left" ? "left" : "session"] +
        encodeURIComponent(entry.session),
      accountRecord(enrollments.value, entry),
    );

  for (const [id, scopes] of moreGrants)
    records.set(
      accountPrefixes.grant + encodeURIComponent(id),
      accountRecord(grants.value, scopes),
    );

  for (const [id, channel] of directory.channels)
    records.set(
      accountPrefixes.channel + encodeURIComponent(id),
      accountRecord(ChannelRecord, channel),
    );

  for (const [id, tombstone] of Rec.toEntries(directory.revoked))
    records.set(
      accountPrefixes.tombstone + encodeURIComponent(id),
      accountRecord(revoked.value, tombstone),
    );

  return records;
};

const saveAccount = Effect.fnUntraced(function* (
  storage: AccountStorage,
  loaded: LoadedAccount,
  state: AccountState,
): Effect.fn.Return<LoadedAccount, never, RuntimeContext> {
  const records = accountRecords(state);

  for (const [key, { value, encoded }] of records) {
    if (loaded.records.has(key) && Equal.equals(loaded.records.get(key), value))
      continue;

    const row = yield* encoded;

    if (
      new TextEncoder().encode(JSON.stringify(row)).byteLength > maxRecordBytes
    )
      return yield* Effect.die("Account record storage capacity exceeded");
    yield* storage.put(key, row);
  }

  for (const key of loaded.records.keys())
    if (!records.has(key)) yield* storage.delete(key);

  const alarm = Option.getOrNull(nextAlarm(state));

  if ((yield* storage.getAlarm()) !== alarm)
    yield* alarm === null ? storage.deleteAlarm() : storage.setAlarm(alarm);

  return {
    state,
    records: new Map(Arr.map([...records], ([key, { value }]) => [key, value])),
  };
});

/**
 * Stores the account in several records and keeps it decoded in memory, so a
 * step writes only the records it changed. One activation owns the storage at a
 * time; any failed write drops the memory and the next step reloads.
 */
export const makeAccountStorage = Effect.fnUntraced(function* (
  storage: AccountStorage,
) {
  const runtime = yield* RuntimeContext;
  const writes = yield* Semaphore.make(1);
  let memory = Option.none<LoadedAccount>();

  const remember = (loaded: Option.Option<LoadedAccount>) =>
    Effect.sync(() => {
      memory = loaded;
    });

  const load = Effect.suspend(() =>
    Option.match(memory, {
      onNone: () => loadAccount(storage),
      onSome: Effect.succeed,
    }),
  );

  const loadForRead = load.pipe(
    Effect.tap((loaded) => remember(Option.some(loaded))),
    (effect) => writes.withPermit(effect),
  );

  return AccountStore.of({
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
            const next = draft(loaded.state);
            const result = f(next);
            next.nextCleanupAt = Option.getOrNull(nextCleanup(next));
            next.nextRecoveryAt = Option.getOrNull(nextRecovery(next));

            return { result, saved: yield* saveAccount(storage, loaded, next) };
          }),
        )
        .pipe(
          Effect.tap(({ saved }) => remember(Option.some(saved))),
          Effect.onError(() => remember(Option.none())),
          Effect.map(({ result }) => result),
          (effect) => writes.withPermit(effect),
          Effect.provideService(RuntimeContext, runtime),
          Effect.orDie,
        ),
  });
});

export const accountStorageLayer = (storage: AccountStorage) =>
  Layer.effect(AccountStore, makeAccountStorage(storage));
