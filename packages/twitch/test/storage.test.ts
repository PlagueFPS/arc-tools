/* oxlint-disable effecttsgo/schema-sync -- Fixture builders and native callbacks validate synchronously; Effect programs use Effect decoders. */
import { expect } from "bun:test";

import * as Test from "@alchemy.run/test/Bun";
import { makeAccountStorage } from "@arctools/twitch/cloudflare";
import {
  BroadcasterId,
  Deadline,
  DispatchOutcome,
  EnrollmentSession,
  InstallationId,
} from "@arctools/twitch/server";
import {
  AccountState,
  ChannelRecord,
  SharedAccount,
  emptyState,
  joinDirectory,
  policy,
  splitAccount,
} from "@arctools/twitch/testing";
import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  Clock,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Array as Arr,
  String as Str,
} from "effect";

import { harness, initial, keyedStorage } from "./account-fixture.js";

const { test } = Test.make({ providers: Layer.empty });

const runtime = RuntimeContext.of({
  Type: "test",
  id: "keyed-storage",
  env: {},
  get: () => Effect.as(Effect.void, undefined),
  set: (key) => Effect.succeed(key),
});

const open = (storage: Parameters<typeof makeAccountStorage>[0]) =>
  makeAccountStorage(storage).pipe(
    Effect.provideService(RuntimeContext, runtime),
  );

const populated = (): AccountState =>
  Schema.decodeSync(AccountState)({
    ...emptyState("revision-one"),
    authGeneration: 17,
    publicRevocationGeneration: 9,
    sender: { login: "sender", id: "100" },
    channels: [
      { id: "300", login: "configured_first" },
      { id: "200", login: "configured_second" },
    ],
    publicMembers: [
      {
        id: "200",
        login: "public_first",
        revocationGeneration: 4,
        cleanupAfter: null,
      },
      {
        id: "400",
        login: "public_second",
        revocationGeneration: 9,
        cleanupAfter: null,
      },
    ],
    grants: {
      "100": ["user:bot", "user:read:chat", "user:write:chat"],
      "200": ["channel:bot"],
      "400": ["channel:bot"],
    },
    oauth: [
      {
        digest: "digest",
        operator: "operator",
        revision: "revision-one",
        generation: 17,
        userId: "100",
        login: "sender",
        roles: ["sender", "broadcaster"],
        scopes: ["user:bot"],
        expiresAt: initial + 1234,
      },
    ],
    enrollments: [
      {
        session: Str.repeat(64)("a"),
        nonce: "nonce-digest",
        revision: "revision-one",
        generation: 17,
        publicRevocationGeneration: 9,
        expiresAt: initial + 4321,
        phase: {
          kind: "exchanging",
          lease: { owner: "exchange-owner", until: initial + 333 },
        },
      },
    ],
    nextRecoveryAt: null,
    repair: {
      kind: "scheduled",
      id: "repair-id",
      due: initial + 200,
      attempts: 3,
    },
    session: {
      token: "canary",
      expiresAt: initial + 99999,
      validatedAt: initial - 123,
      generation: "session-generation",
    },
    tokenLease: { owner: "token-owner", until: initial + 12 },
    tokenRetryAt: initial + 13,
    nextCredentialCheck: initial + 100,
    nextCleanupAt: initial + 222,
    setupLease: {
      owner: "setup-owner",
      until: initial + 4567,
      revision: "revision-one",
      generation: 17,
    },
    subscriptions: {
      "200": {
        id: "sub-200",
        broadcasterId: "200",
        senderId: "100",
        callback: "https://fixture.invalid/webhooks/twitch",
        binding: "binding",
        status: "enabled",
      },
      "receipt/key%": {
        id: "orphan-proof",
        broadcasterId: "500",
        senderId: "old-sender",
        callback: "https://old.invalid/webhooks/twitch",
        binding: "old-binding",
        status: "authorization_revoked",
      },
      ["__proto__"]: {
        id: "prototype-proof",
        broadcasterId: "600",
        senderId: "old-sender",
        callback: "https://old.invalid/webhooks/twitch",
        binding: "old-binding",
        status: "enabled",
      },
    },
    revoked: {
      "old/receipt%": {
        until: initial + 3456,
        reason: "retired",
        deleteDue: null,
      },
      "sub-200": { until: initial + 6543, reason: "authorization-revoked" },
      revoked: { until: initial + 2345, reason: "revoked" },
    },
    attempts: {
      waiting: {
        kind: "waiting",
        fingerprint: "waiting-fingerprint",
        deadline: initial + 111,
        retainUntil: initial + 222,
        retryAt: initial + 99,
      },
      sending: {
        kind: "sending",
        fingerprint: "sending-fingerprint",
        deadline: initial + 333,
        retainUntil: initial + 444,
        owner: "send-owner",
        instance: "send-instance",
      },
      terminal: {
        kind: "terminal",
        fingerprint: "terminal-fingerprint",
        deadline: initial + 555,
        retainUntil: initial + 666,
        outcome: { kind: "ambiguous" },
        privateCode: "private-code",
      },
    },
    reservations: [
      { channel: "200", at: initial - 123 },
      { channel: "300", at: initial - 100 },
    ],
    apiBlockedUntil: initial + 321,
    credentialFailures: 2,
  });

test(
  "first use atomically initializes current keyed tables without a legacy marker",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    const store = yield* open(memory.storage);
    expect(memory.values.size).toBe(0);
    expect(yield* store.update((state) => structuredClone(state))).toEqual(
      emptyState(""),
    );
    expect([...memory.values.keys()].sort()).toEqual([
      "account:attempts:v1",
      "account:enrollments:v1",
      "account:oauth:v1",
      "account:shared:v1",
    ]);
    expect(memory.values.get("account:oauth:v1")).toEqual([]);
    expect(memory.values.get("account:attempts:v1")).toEqual({});
    expect(memory.values.get("account:enrollments:v1")).toEqual([]);
    expect(
      Schema.is(SharedAccount)(memory.values.get("account:shared:v1")),
    ).toBe(true);
    expect(memory.alarm()).toBeNull();
    expect(
      Arr.some(memory.traces, (entry) => !!(entry.key === "account:v1")),
    ).toBe(false);
  }),
);

test(
  "populated and malformed old snapshots are ignored and untouched before and after keyed initialization",
  Effect.gen(function* () {
    for (const old of [
      yield* Schema.encodeEffect(AccountState)(populated()),
      { malformed: true },
      "not JSON",
    ]) {
      const memory = yield* keyedStorage();
      memory.values.set("account:v1", structuredClone(old));
      const store = yield* open(memory.storage);
      expect(yield* store.update((state) => structuredClone(state))).toEqual(
        emptyState(""),
      );
      expect(memory.values.get("account:v1")).toEqual(old);
      const before = structuredClone(memory.values);
      const reopened = yield* open(memory.storage);
      expect(yield* reopened.update((state) => structuredClone(state))).toEqual(
        emptyState(""),
      );
      expect(memory.values).toEqual(before);
      expect(
        Arr.some(memory.traces, (entry) => !!(entry.key === "account:v1")),
      ).toBe(false);
      expect(
        Arr.some(
          [...memory.values.values()],
          (value) =>
            !!Schema.is(Schema.Struct({ layout: Schema.String }))(value),
        ),
      ).toBe(false);
    }
  }),
);

test(
  "keyed reconstruction preserves every field, membership source, order and subscription map key without rewriting records",
  Effect.gen(function* () {
    const original = populated();
    expect(joinDirectory(splitAccount(original))).toEqual(original);
    const memory = yield* keyedStorage();
    memory.restore(original);
    const before = structuredClone(memory.values);
    const store = yield* open(memory.storage);
    expect(yield* store.update((state) => structuredClone(state))).toEqual(
      original,
    );
    expect(memory.alarm()).toBe(original.nextCredentialCheck);

    const orphan = yield* Schema.decodeUnknownEffect(ChannelRecord)(
      memory.values.get("account:channel:v1/receipt%2Fkey%25"),
    );

    expect(orphan.configured).toEqual([]);
    expect(orphan.public).toEqual([]);
    expect(orphan.subscription).toEqual(
      original.subscriptions["receipt/key%"] ?? null,
    );
    const reconstructed = yield* open(memory.storage);
    expect(
      yield* reconstructed.update((state) => structuredClone(state)),
    ).toEqual(original);
    expect(memory.values).toEqual(before);
    expect(memory.control.mutations).toBe(0);
    expect(
      Arr.some(memory.traces, (entry) => !!(entry.key === "account:v1")),
    ).toBe(false);
  }),
);

test(
  "every bootstrap write and alarm rolls back and can retry after reopening",
  Effect.gen(function* () {
    const initialize = (store: Effect.Success<ReturnType<typeof open>>) =>
      store.update((state) => {
        state.nextCredentialCheck = initial + 100;
      });

    const baseline = yield* keyedStorage();
    yield* initialize(yield* open(baseline.storage));
    const mutations = baseline.control.mutations;
    expect(mutations).toBe(5);

    for (let failAt = 1; failAt <= mutations; failAt++) {
      const memory = yield* keyedStorage();
      const old = { malformed: true };
      memory.values.set("account:v1", old);
      memory.control.failAt = failAt;
      expect(
        Exit.isFailure(
          yield* Effect.exit(initialize(yield* open(memory.storage))),
        ),
      ).toBe(true);
      expect([...memory.values]).toEqual([["account:v1", old]]);
      expect(memory.alarm()).toBeNull();
      memory.control.failAt = 0;
      const reopened = yield* open(memory.storage);
      yield* initialize(reopened);
      expect(yield* reopened.update((state) => structuredClone(state))).toEqual(
        { ...emptyState(""), nextCredentialCheck: initial + 100 },
      );
      expect(memory.values).toEqual(
        new Map([["account:v1", old], ...baseline.values]),
      );
      expect(memory.alarm()).toBe(baseline.alarm());
    }
  }),
);

test(
  "missing shared headers reject every partial keyed layout without replacing records",
  Effect.gen(function* () {
    for (const key of [
      "account:channel:v1/200",
      "account:tombstone:v1/receipt",
      "account:oauth:v1",
      "account:attempts:v1",
      "account:enrollments:v1",
    ]) {
      const memory = yield* keyedStorage();
      memory.values.set(key, { retained: "fact" });
      const before = structuredClone(memory.values);
      const store = yield* open(memory.storage);

      for (const operation of [store.read, store.update(() => undefined)])
        expect(Exit.isFailure(yield* Effect.exit(operation))).toBe(true);
      expect(memory.values).toEqual(before);
      expect(memory.control.mutations).toBe(0);
    }
  }),
);

test(
  "joined reads reject missing or malformed current tables and malformed shared headers without clearing data",
  Effect.gen(function* () {
    for (const key of [
      "account:oauth:v1",
      "account:attempts:v1",
      "account:enrollments:v1",
    ]) {
      for (const value of [undefined, { corrupt: true }]) {
        const memory = yield* keyedStorage();
        memory.restore(populated());

        if (value === undefined) memory.values.delete(key);
        else memory.values.set(key, value);
        const before = structuredClone(memory.values);
        const store = yield* open(memory.storage);
        expect(
          Exit.isFailure(yield* Effect.exit(store.update(() => undefined))),
        ).toBe(true);
        expect(memory.values).toEqual(before);
        expect(memory.control.mutations).toBe(0);
      }
    }

    for (const header of [
      null,
      { corrupt: true },
      {
        ...splitAccount(populated()).shared,
        publicRevocationGeneration: undefined,
      },
    ]) {
      const memory = yield* keyedStorage();
      memory.restore(populated());
      memory.values.set("account:shared:v1", header);
      const before = structuredClone(memory.values);
      const store = yield* open(memory.storage);

      for (const operation of [store.read, store.update(() => undefined)])
        expect(Exit.isFailure(yield* Effect.exit(operation))).toBe(true);
      expect(memory.values).toEqual(before);
      expect(memory.control.mutations).toBe(0);
    }
  }),
);

for (const path of [
  "cached",
  "refresh",
  "validation",
  "failure",
  "unauthorized",
]) {
  test(
    `${path} dispatch reads nothing from storage and writes only what it changed`,
    Effect.gen(function* () {
      const h = yield* harness();
      yield* Effect.gen(function* () {
        h.control.appExpires = 7200;
        yield* h.authorize();
        const { session } = yield* h.store.read;

        if (!session) return yield* Effect.die("Missing token");

        if (path === "refresh") h.time(session.expiresAt);

        if (path === "validation" || path === "failure")
          h.time(session.validatedAt + 3_600_000);

        if (path === "failure") h.control.appClient = "wrong-client";

        if (path === "unauthorized")
          h.control.result = { kind: "unauthorized" };
        h.memory.traces.length = 0;
        const outcome = yield* h.account.dispatch(h.send(`path-${path}`));
        expect(outcome.kind).toBe(
          path === "failure" || path === "unauthorized" ? "retryable" : "sent",
        );
        expect(
          Arr.filter(
            h.memory.traces,
            (entry) =>
              !["account:shared:v1", "account:attempts:v1", "alarm"].includes(
                entry.key,
              ),
          ),
        ).toEqual([]);
        expect(
          Arr.some(h.memory.traces, (entry) => entry.operation === "list"),
        ).toBe(false);
        expect(h.control.mints).toBe(path === "refresh" ? 2 : 1);
        expect(h.control.sends).toBe(path === "failure" ? 0 : 1);
      }).pipe(Effect.provideService(Clock.Clock, h.clock));
    }),
  );
}

test(
  "one activation loads the account once and reading it writes nothing",
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.gen(function* () {
      yield* h.authorize();
      h.time(initial + 1);
      h.consumeAlarm();
      h.memory.traces.length = 0;
      const reconstructed = yield* h.construct();
      yield* reconstructed.credentialAlarm;
      expect(h.nativeAlarmAt()).toBeGreaterThan(initial + 1);
      expect(
        Arr.filter(h.memory.traces, (entry) => entry.operation === "list"),
      ).toHaveLength(1);
      // A minute later the finished send is due for cleanup.
      yield* h.account.dispatch(h.send("finished", "200", h.now() + 10_000));
      h.time(h.now() + 60_000);
      const before = structuredClone(h.memory.values);
      h.memory.traces.length = 0;
      expect((yield* reconstructed.service.status).attempts).toBe(0);
      yield* reconstructed.enrollment
        .status(EnrollmentSession.make(Str.repeat(64)("a")))
        .pipe(Effect.exit);
      expect(h.memory.traces).toEqual([]);
      expect(h.memory.values).toEqual(before);
    }).pipe(Effect.provideService(Clock.Clock, h.clock));
  }),
);

test(
  "a failed write is forgotten and the next step continues from what is stored",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    memory.restore(populated());
    const store = yield* open(memory.storage);
    const saved = structuredClone(yield* store.read);
    memory.control.failAt = memory.control.mutations + 1;
    expect(
      Exit.isFailure(
        yield* Effect.exit(
          store.update((state) => {
            state.credentialFailures = 9;
            delete state.subscriptions["200"];
          }),
        ),
      ),
    ).toBe(true);
    expect(yield* store.read).toEqual(saved);

    const thrown = store.update((state) => {
      state.credentialFailures = 9;
      state.grants["200"] = [];
      throw new Error("Injected step failure");
    });

    expect(Exit.isFailure(yield* Effect.exit(thrown))).toBe(true);
    expect(yield* store.read).toEqual(saved);
    yield* store.update((state) => {
      state.credentialFailures += 1;
    });
    const reopened = yield* open(memory.storage);
    expect(yield* reopened.read).toEqual({
      ...saved,
      credentialFailures: saved.credentialFailures + 1,
    });
  }),
);

test(
  "finished sign-ins move from the enrollment table to their own records",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    const [pending] = populated().enrollments;

    if (!pending) return yield* Effect.die("Missing enrollment");

    const member = {
      ...pending,
      session: Str.repeat(64)("c"),
      phase: { kind: "member", broadcasterId: "400" },
    };

    const failed = {
      ...pending,
      session: Str.repeat(64)("d"),
      phase: { kind: "failed", reason: "denied" },
    };

    memory.restore(populated());
    memory.values.set("account:enrollments:v1", [pending, member, failed]);
    const store = yield* open(memory.storage);
    yield* store.update(() => undefined);
    expect(memory.values.get("account:enrollments:v1")).toEqual([pending]);

    for (const entry of [member, failed])
      expect(memory.values.get(`account:session:v1/${entry.session}`)).toEqual(
        entry,
      );
    const reopened = yield* open(memory.storage);
    expect((yield* reopened.read).enrollments).toEqual(
      (yield* store.read).enrollments,
    );

    yield* reopened.update((state) => {
      state.enrollments = [];
    });
    expect(
      Arr.filter([...memory.values.keys()], (key) =>
        Str.startsWith("account:session:")(key),
      ),
    ).toEqual([]);
  }),
);

test(
  "thousands of channels with a browser session each are stored and read back",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    memory.restore(populated());
    const store = yield* open(memory.storage);
    const [entry] = populated().enrollments;

    if (!entry) return yield* Effect.die("Missing enrollment");

    const ids = Arr.makeBy(5_000, (index) =>
      BroadcasterId.make(String(9_000_000_000 + index)),
    );

    yield* store.update((state) => {
      state.publicMembers = Arr.map(ids, (id) => ({
        id,
        login: `channel_${id}`,
        revocationGeneration: 0,
        cleanupAfter: null,
      }));
      state.enrollments = Arr.map(ids, (id) => ({
        ...entry,
        session: EnrollmentSession.make(id.padStart(64, "0")),
        phase: { kind: "member", broadcasterId: id },
      }));

      for (const id of ids) state.grants[id] = ["channel:bot"];
    });

    const saved = yield* store.read;
    const reopened = yield* open(memory.storage);
    const loaded = yield* reopened.read;
    expect(loaded.publicMembers).toEqual(saved.publicMembers);
    expect(loaded.grants).toEqual(saved.grants);
    expect(loaded.enrollments).toHaveLength(ids.length);

    const last = ids.at(-1);

    if (!last) return yield* Effect.die("Missing channel");
    memory.traces.length = 0;
    yield* reopened.update((state) => {
      delete state.grants[last];
    });
    expect(memory.traces).toEqual([
      { operation: "delete", key: `account:grant:v1/${last}` },
    ]);
  }),
);

test(
  "a left session moves from the enrollment table to its own record",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    const [pending] = populated().enrollments;

    if (!pending) return yield* Effect.die("Missing enrollment");

    const left = {
      ...pending,
      session: Str.repeat(64)("b"),
      phase: { kind: "left", broadcasterId: "400", login: "public_second" },
    };

    memory.restore(populated());
    memory.values.set("account:enrollments:v1", [pending, left]);
    const store = yield* open(memory.storage);
    yield* store.update(() => undefined);
    expect(memory.values.get("account:enrollments:v1")).toEqual([pending]);
    expect(memory.values.get(`account:left:v1/${left.session}`)).toEqual(left);
    const reopened = yield* open(memory.storage);
    expect((yield* reopened.read).enrollments).toEqual(
      (yield* store.read).enrollments,
    );
  }),
);

test(
  "joined updates write changed records and roll back record and native alarm changes together",
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.gen(function* () {
      yield* h.authorize();
      h.memory.traces.length = 0;
      yield* h.store.update(() => undefined);
      expect(
        Arr.filter(h.memory.traces, (entry) => !!(entry.operation === "put")),
      ).toEqual([]);
      h.memory.traces.length = 0;
      yield* h.store.update((state) => {
        const prior = state.subscriptions["200"];

        if (prior)
          state.subscriptions["200"] = {
            ...prior,
            status: "webhook_callback_verification_pending",
          };
      });
      expect(
        Arr.map(
          Arr.filter(h.memory.traces, (entry) => !!(entry.operation === "put")),
          (entry) => entry.key,
        ),
      ).toEqual(["account:channel:v1/200"]);
      const before = structuredClone(h.memory.values);
      const alarm = h.nativeAlarmAt();
      h.memory.control.failAt = h.memory.control.mutations + 2;
      expect(
        Exit.isFailure(
          yield* Effect.exit(
            h.store.update((state) => {
              state.nextCredentialCheck = initial + 12;
            }),
          ),
        ),
      ).toBe(true);
      expect(h.memory.values).toEqual(before);
      expect(h.nativeAlarmAt()).toBe(alarm);
    }).pipe(Effect.provideService(Clock.Clock, h.clock));
  }),
);

test(
  "an interrupted send stays ambiguous after reconstruction and expired tombstones are dropped",
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.gen(function* () {
      yield* h.authorize();
      const proof = h.snapshot().subscriptions["200"];

      if (!proof) return yield* Effect.die("Missing proof");
      yield* h.store.update((state) => {
        state.revoked[proof.id] = {
          until: initial,
          reason: "retired",
          deleteDue: null,
        };
      });
      h.control.sendGate = yield* Deferred.make<void>();
      h.control.sendStarted = yield* Deferred.make<void>();
      const input = h.send("interrupted-keyed");
      const sending = yield* h.account.dispatch(input).pipe(Effect.forkChild);

      yield* Deferred.await(h.control.sendStarted);
      expect(h.control.sends).toBe(1);
      expect(h.memory.values.has(`account:tombstone:v1/${proof.id}`)).toBe(
        false,
      );
      const reconstructed = yield* h.construct();
      expect(yield* reconstructed.service.dispatch(input)).toEqual({
        kind: "ambiguous",
      });
      yield* Deferred.succeed(h.control.sendGate, undefined);
      expect(yield* Fiber.join(sending)).toEqual({ kind: "ambiguous" });
      expect(h.control.sends).toBe(1);
    }).pipe(Effect.provideService(Clock.Clock, h.clock));
  }),
);

test(
  "joined updates enforce independent record size limits without an aggregate account ceiling",
  Effect.gen(function* () {
    const state = populated();
    const proof = state.subscriptions["200"];

    if (!proof) return yield* Effect.die("Missing proof");

    for (let index = 0; index < 24; index++)
      state.subscriptions[`receipt-${index}`] = {
        ...proof,
        id: `proof-${index}`,
        binding: Str.repeat(8 * 1024)("b"),
      };
    expect(
      new TextEncoder().encode(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
          state,
        ).pipe(Effect.orDie),
      ).byteLength,
    ).toBeGreaterThan(120 * 1024);
    const memory = yield* keyedStorage();
    const store = yield* open(memory.storage);
    yield* store.update((record) => {
      Object.assign(record, state);
    });
    expect(yield* store.update((record) => structuredClone(record))).toEqual(
      state,
    );

    for (const oversize of [
      {
        ...state,
        subscriptions: {
          "200": { ...proof, binding: Str.repeat(121 * 1024)("b") },
        },
      },
      { ...state, grants: { "100": [Str.repeat(121 * 1024)("s")] } },
      {
        ...state,
        attempts: {
          waiting: {
            kind: "waiting",
            fingerprint: Str.repeat(121 * 1024)("f"),
            deadline: initial + 10,
            retainUntil: initial + 100,
            retryAt: initial + 1,
          },
        },
      },
    ]) {
      const before = structuredClone(memory.values);
      const alarm = memory.alarm();
      expect(
        Exit.isFailure(
          yield* Effect.exit(
            store.update((record) => {
              Object.assign(
                record,
                Schema.decodeUnknownSync(AccountState)(oversize),
              );
            }),
          ),
        ),
      ).toBe(true);
      expect(memory.values).toEqual(before);
      expect(memory.alarm()).toBe(alarm);
    }
  }),
);

test(
  "an unreadable channel record leaves every other channel working and stays stored until setup replaces it",
  Effect.gen(function* () {
    for (const corrupt of [
      { corrupt: true },
      "not a record",
      {
        configured: [{ position: 1, member: { id: "999", login: "other" } }],
        public: [],
        subscription: null,
      },
      {
        configured: [],
        public: [],
        subscription: null,
        discardedFact: "proof",
      },
    ]) {
      const h = yield* harness();
      yield* Effect.gen(function* () {
        yield* h.authorize();
        const healthy = h.snapshot().subscriptions["200"];

        if (!healthy) return yield* Effect.die("Missing proof");
        const key = "account:channel:v1/300";
        h.memory.values.set(key, corrupt);
        const { service, credentialAlarm } = yield* h.construct();

        expect(
          Arr.map((yield* service.status).channels, ({ id }) => String(id)),
        ).toEqual(["200"]);
        yield* service.observeSubscription({
          ...healthy,
          broadcasterId: BroadcasterId.make("200"),
        });
        expect((yield* service.dispatch(h.send("healthy"))).kind).toBe("sent");
        h.time(initial + 1);
        yield* credentialAlarm;
        expect(h.memory.values.get(key)).toEqual(corrupt);

        const repaired = yield* service.setup("operator");
        expect(repaired.authorizations).toEqual([]);
        expect(repaired.status.setup).toBe("ready");
        expect(
          Arr.map(repaired.status.channels, ({ id }) => String(id)),
        ).toEqual(["200", "300"]);
        expect(h.snapshot().subscriptions["200"]).toEqual(healthy);
        expect(Schema.is(ChannelRecord)(h.memory.values.get(key))).toBeTrue();
        h.time(initial + 2_000);
        expect((yield* service.dispatch(h.send("repaired", "300"))).kind).toBe(
          "sent",
        );
      }).pipe(Effect.provideService(Clock.Clock, h.clock));
    }
  }),
);

test(
  "unreadable tombstones and left sessions are set aside without losing the account",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    memory.restore(populated());
    const before = yield* (yield* open(memory.storage)).read;
    memory.values.set("account:tombstone:v1/broken", { corrupt: true });
    memory.values.set("account:left:v1/broken", { corrupt: true });
    memory.values.set("account:tombstone:v1/%E0%A4%A", { corrupt: true });
    const stored = structuredClone(memory.values);
    const store = yield* open(memory.storage);
    expect(yield* store.read).toEqual(before);
    yield* store.update(() => undefined);
    expect(memory.values).toEqual(stored);
  }),
);

test(
  "two broadcaster dispatches share reservations and keep original deadlines",
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.gen(function* () {
      yield* h.authorize();
      yield* h.store.update((state) => {
        state.reservations = Array.from({ length: 19 }, () => ({
          channel: "other",
          at: initial,
        }));
      });
      expect(
        (yield* h.account.dispatch(
          h.send("last-allowance", "200", initial + 40_000),
        )).kind,
      ).toBe("sent");
      const input = h.send("other-waiting", "300", initial + 40_000);
      expect(yield* h.account.dispatch(input)).toEqual(
        yield* Schema.decodeEffect(DispatchOutcome)({
          kind: "retryable",
          retryAt: initial + 30_000,
        }),
      );

      const original = (yield* h.store.read).attempts[input.attemptId];

      expect(original?.deadline).toBe(input.deadline);
      const reconstructed = yield* h.construct();
      h.time(initial + 30_000);
      expect((yield* reconstructed.service.dispatch(input)).kind).toBe("sent");

      const completed = (yield* h.store.read).attempts[input.attemptId];

      expect(completed?.deadline).toBe(input.deadline);
      expect(completed?.retainUntil).toBe(original?.retainUntil);
      expect(h.control.sends).toBe(2);
    }).pipe(Effect.provideService(Clock.Clock, h.clock));
  }),
);

test(
  "a channel that made the bot a moderator or VIP sends past the standard allowance",
  Effect.gen(function* () {
    const h = yield* harness();
    yield* Effect.gen(function* () {
      yield* h.authorize();

      const reserve = (channel: string, count: number) =>
        h.store.update((state) => {
          state.reservations = Array.from({ length: count }, () => ({
            channel,
            at: initial - 2_000,
          }));
        });

      const send = (attemptId: string, channel = "200") =>
        h.account
          .dispatch(h.send(attemptId, channel, initial + 20_000))
          .pipe(Effect.map(({ kind }) => kind));

      const badges = Effect.fnUntraced(function* (senderElevated?: boolean) {
        const { subscriptionId } = h.send("source").source;

        return yield* h.account.observeSubscription({
          id: subscriptionId,
          broadcasterId: BroadcasterId.make("200"),
          senderId: "100",
          binding: "fixture-binding",
          callback: "https://fixture.invalid/webhooks/twitch",
          status: "enabled",
          senderElevated,
        });
      });

      yield* reserve("other", 20);
      expect(yield* send("standard")).toBe("expired");
      yield* reserve("200", 10);
      expect(yield* send("standard-share")).toBe("expired");

      expect((yield* badges(true)).kind).toBe("ready");
      yield* badges();
      yield* reserve("other", 99);
      expect(yield* send("elevated")).toBe("sent");
      yield* reserve("other", 100);
      expect(yield* send("elevated-full")).toBe("expired");
      yield* reserve("200", 20);
      expect(yield* send("elevated-share")).toBe("expired");
      yield* reserve("other", 20);
      expect(yield* send("another-channel", "300")).toBe("expired");

      yield* badges(false);
      expect(yield* send("standard-again")).toBe("expired");
    }).pipe(Effect.provideService(Clock.Clock, h.clock));
  }),
);

test(
  "the most send attempts the account retains fit their record",
  Effect.gen(function* () {
    const memory = yield* keyedStorage();
    memory.restore(populated());
    const store = yield* open(memory.storage);
    const uuid = "00000000-0000-4000-8000-000000000000";

    yield* store.update((state) => {
      state.attempts = Object.fromEntries(
        Arr.makeBy(policy.maxAttempts, (index) => [
          `${index}`.padStart(160, "0"),
          {
            kind: "sending" as const,
            channel: BroadcasterId.make("1234567890"),
            source: {
              installationId: InstallationId.make(uuid),
              subscriptionId: uuid,
            },
            fingerprint: Str.repeat(64)("f"),
            deadline: Deadline.make(initial),
            retainUntil: initial,
            owner: uuid,
            instance: uuid,
          },
        ]),
      );
    });
    expect(Object.keys((yield* store.read).attempts)).toHaveLength(
      policy.maxAttempts,
    );
  }),
);
