/* oxlint-disable effecttsgo/strict-effect-provide -- Each isolated test or fixture is an entry point that owns its injected layer scope. */
import { describe, expect } from "bun:test";

import * as Test from "@alchemy.run/test/Bun";
import { makeFixture } from "@arctools/arc-data/testing";
import { AttemptId, Deadline, AccountError } from "@arctools/twitch/server";
import {
  Result,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Array as Arr,
  Record as Rec,
  String as Str,
  Schema,
  Option,
} from "effect";
import { TestClock } from "effect/testing";

import { WorkId } from "../src/contracts.js";
import {
  discordResponse,
  encodedBytes,
  friendlyFailure,
} from "../src/presentation.js";
import { fits, tenantPolicy, TenantState } from "../src/tenant/state.js";
import {
  discordReceipt,
  tenantFixture,
  twitchReceipt,
} from "./tenant-fixture.js";

const { test: effectTest } = Test.make({ providers: Layer.empty });

const test = <E>(name: string, effect: Effect.Effect<void, E>) =>
  effectTest(name, effect.pipe(Effect.provide(TestClock.layer())));

describe("Tenant durable behavior", () => {
  for (const transport of ["discord", "twitch"] as const)
    test(
      `${transport} retention expires without another command after uninstall or revocation`,
      Effect.gen(function* () {
        const fixture = yield* tenantFixture();
        const tenant = yield* fixture.construct();

        if (transport === "discord")
          yield* tenant.respondDiscord(discordReceipt());
        else {
          yield* tenant.acceptTwitch(twitchReceipt());
          yield* fixture.drain;
        }

        const until = transport === "discord" ? 603000 : 610000;
        expect(fixture.alarm()).toBe(until);
        yield* TestClock.setTime(until - 1);
        const restored = yield* fixture.construct("restored");
        yield* restored.recover();
        expect(Rec.keys(fixture.snapshot().works)).toEqual(["work"]);
        yield* TestClock.setTime(until);
        yield* restored.recover();
        expect(fixture.snapshot().works).toEqual({});
        expect(fixture.alarm()).toBeNull();
        expect(fixture.values.size).toBe(0);
        expect(fixture.deletions()).toBeGreaterThan(0);
        expect(fixture.sent).toHaveLength(transport === "twitch" ? 1 : 0);
      }),
    );

  test(
    "!commands replies in chat with the website's command list",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      yield* tenant.acceptTwitch({
        ...twitchReceipt(),
        invocation: { command: "commands", input: "" },
      });
      yield* fixture.drain;
      expect(Arr.map(fixture.sent, ({ text }) => text)).toEqual([
        "See every command at https://website.invalid/#commands",
      ]);
    }),
  );

  test(
    "failed deletion keeps a retry alarm and recovery can finish after reconstruction",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      yield* tenant.respondDiscord(discordReceipt());
      yield* TestClock.setTime(603000);
      fixture.beforeDelete(Effect.die("DELETE-FAILURE"));
      expect(
        Exit.isFailure(yield* tenant.recover().pipe(Effect.exit)),
      ).toBeTrue();
      expect(fixture.alarm()).toBe(604000);
      expect(fixture.values.size).toBeGreaterThan(0);
      fixture.beforeDelete(Effect.void);
      yield* TestClock.setTime(604000);
      const restored = yield* fixture.construct("restored");
      yield* restored.recover();
      expect(fixture.values.size).toBe(0);
      expect(fixture.alarm()).toBeNull();
    }),
  );

  test(
    "admission waits for deletion and the new installation survives cleanup",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      yield* tenant.respondDiscord(discordReceipt());
      yield* TestClock.setTime(603000);
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.beforeDelete(
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        ),
      );
      const cleanup = yield* tenant.recover().pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      const fresh = yield* tenant
        .respondDiscord(discordReceipt("fresh", 603000))
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(0);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(cleanup);
      expect((yield* Fiber.join(fresh)).data.flags).toBe(0);
      expect(Rec.keys(fixture.snapshot().works)).toEqual(["fresh"]);
      expect(fixture.alarm()).toBe(1206000);
    }),
  );

  test(
    "expiry preserves newer commands and an emptied tenant accepts a fresh installation",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      yield* tenant.respondDiscord(discordReceipt("old"));
      yield* TestClock.setTime(1000);
      yield* tenant.respondDiscord(discordReceipt("newer", 1000));
      yield* TestClock.setTime(603000);
      yield* tenant.recover();
      expect(Rec.keys(fixture.snapshot().works)).toEqual(["newer"]);
      expect(fixture.alarm()).toBe(604000);
      expect(fixture.deletions()).toBe(0);
      yield* TestClock.setTime(604000);
      yield* tenant.recover();
      expect(fixture.values.size).toBe(0);
      const reinstalled = yield* fixture.construct("reinstalled");
      expect(
        (yield* reinstalled.respondDiscord(discordReceipt("fresh", 604000)))
          .data.flags,
      ).toBe(0);
      expect(Rec.keys(fixture.snapshot().works)).toEqual(["fresh"]);
      expect(fixture.alarm()).toBe(1207000);
    }),
  );

  test(
    "admission persists the original deadline, useful alarm and claim before launch; duplicates cannot change them",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      expect(yield* tenant.acceptTwitch(twitchReceipt())).toEqual({
        kind: "accepted",
      });
      expect(fixture.alarm()).toBe(4000);
      expect(fixture.snapshot().works.work).toMatchObject({
        kind: "computing",
        deadline: 10000,
        claim: { activation: "first", until: 4000 },
      });
      yield* TestClock.setTime(500);
      expect(yield* tenant.acceptTwitch(twitchReceipt("work", 500))).toEqual({
        kind: "duplicate",
      });
      expect(fixture.snapshot().works.work?.deadline).toBe(
        Deadline.make(10000),
      );
      expect(fixture.launches).toHaveLength(1);

      const conflict = yield* tenant
        .acceptTwitch({
          ...twitchReceipt(),
          fingerprint: Str.repeat(64)("b"),
        })
        .pipe(Effect.result);

      expect(conflict).toMatchObject(Result.fail({ code: "conflict" }));
      yield* fixture.drain;
      expect(fixture.sent).toHaveLength(1);
      expect(fixture.sent[0]).toMatchObject({
        attemptId: "work:0",
        text: "Sensors can be sold for 10 coins each",
        deadline: 10000,
        replyParentId: "parent",
      });
      expect(fixture.snapshot().works.work).toEqual({
        transport: "twitch",
        source: twitchReceipt().source,
        id: WorkId.make("work"),
        fingerprint: Str.repeat(64)("a"),
        receivedAt: 0,
        deadline: Deadline.make(10000),
        retainUntil: 610000,
        kind: "terminal",
        outcome: "sent",
      });
      expect(fixture.alarm()).toBe(610000);
    }),
  );
  test(
    "reconstruction recomputes interrupted work with a fresh generation and suppresses stale completion",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const old = yield* fixture.construct();
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.source.respond(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);

          return Response.json({
            data: [{ id: "sensors", name: "Old", value: 1 }],
          });
        }),
      );
      yield* old.acceptTwitch(twitchReceipt());
      const running = yield* fixture.drain.pipe(Effect.forkChild);
      yield* Deferred.await(entered);
      const fresh = yield* makeFixture();
      fresh.body({ data: [{ id: "sensors", name: "New", value: 20 }] });
      const next = yield* fixture.construct("second", fresh.data);
      yield* next.recover();
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(running);
      expect(Arr.map(fixture.sent, (send) => send.text)).toEqual([
        "New can be sold for 20 coins each",
      ]);
      expect(fixture.snapshot().generation).toBe(3);
      expect(fixture.alarm()).toBe(610000);
    }),
  );
  test(
    "unknown account RPC completion recovers the exact same attempt and frozen plan",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const first = yield* fixture.construct();
      let calls = 0;
      fixture.dispatch((input) =>
        Effect.gen(function* () {
          fixture.sent.push(input);
          calls++;

          if (calls === 1) return yield* new AccountError({ code: "provider" });

          return { kind: "sent", messageId: "same" } as const;
        }),
      );
      yield* first.acceptTwitch(twitchReceipt());
      yield* fixture.drain;
      expect(fixture.snapshot().works.work?.kind).toBe("delivering");
      expect(fixture.alarm()).toBe(250);
      const second = yield* fixture.construct("second");
      yield* second.recover();
      expect(fixture.sent).toHaveLength(2);
      expect(fixture.sent[1]).toEqual(fixture.sent[0]);
      expect(fixture.snapshot().works.work).toMatchObject({
        kind: "terminal",
        outcome: "sent",
      });
    }),
  );
  test(
    "safe rate retries use the original cutoff and native wake time; expiry never starts another send",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      fixture.dispatch((input) =>
        Effect.sync(() => {
          fixture.sent.push(input);

          return { kind: "retryable", retryAt: Deadline.make(9000) };
        }),
      );
      yield* tenant.acceptTwitch(twitchReceipt());
      yield* fixture.drain;
      expect(fixture.alarm()).toBe(9000);
      yield* TestClock.setTime(8999);
      yield* tenant.recover();
      expect(fixture.sent).toHaveLength(1);
      yield* TestClock.setTime(10000);
      yield* tenant.recover();
      expect(fixture.sent).toHaveLength(1);
      expect(fixture.snapshot().works.work).toMatchObject({
        kind: "terminal",
        outcome: "expired",
        deadline: 10000,
      });
      expect(fixture.alarm()).toBe(610000);
    }),
  );

  for (const kind of ["ambiguous", "rejected", "expired"] as const)
    test(
      `${kind} first part stops the remaining frozen parts`,
      Effect.gen(function* () {
        const fixture = yield* tenantFixture();
        const tenant = yield* fixture.construct();
        fixture.source.body({
          data: [{ id: "sensors", name: Str.repeat(1200)("x"), value: 10 }],
        });
        fixture.dispatch((input) =>
          Effect.sync(() => {
            fixture.sent.push(input);

            return { kind };
          }),
        );
        yield* tenant.acceptTwitch(twitchReceipt());
        yield* fixture.drain;
        expect(fixture.sent).toHaveLength(1);
        expect(
          Option.getOrUndefined(
            Option.map(
              Option.fromNullishOr(fixture.sent[0]?.text),
              (effectNativeValue0) =>
                Str.startsWith("[1/3]: ")(effectNativeValue0),
            ),
          ),
        ).toBeTrue();
        expect(fixture.snapshot().works.work).toMatchObject({
          kind: "terminal",
          outcome: kind,
        });
        expect(
          yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
            fixture.snapshot(),
          ).pipe(Effect.orDie),
        ).not.toContain("parent");
      }),
    );
  test(
    "a full set of active commands rejects overload without evicting a live replay record",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();

      for (let n = 0; n < tenantPolicy.active.twitch; n++)
        yield* tenant.acceptTwitch(twitchReceipt(`work-${n}`));
      expect(
        yield* tenant
          .acceptTwitch(twitchReceipt("overflow"))
          .pipe(Effect.result),
      ).toMatchObject(Result.fail({ code: "capacity" }));
      expect(Rec.keys(fixture.snapshot().works)).toHaveLength(
        tenantPolicy.active.twitch,
      );
      expect(fits(fixture.snapshot())).toBeTrue();
    }),
  );
  test(
    "a full set of live replay tombstones rejects new work and expired tombstones alone can be reclaimed",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();

      yield* tenant.respondDiscord(discordReceipt("work-0"));
      yield* fixture.store.update((state) => {
        const finished = state.works["work-0"];

        if (!finished) return;

        for (let n = 1; n < tenantPolicy.retained; n++) {
          const id = WorkId.make(`work-${n}`);
          state.works[id] = { ...finished, id };
        }
      });
      expect(Rec.keys(fixture.snapshot().works)).toHaveLength(
        tenantPolicy.retained,
      );
      expect(
        yield* tenant
          .respondDiscord(discordReceipt("overflow"))
          .pipe(Effect.result),
      ).toMatchObject(Result.fail({ code: "capacity" }));
      expect(
        (yield* tenant.respondDiscord(discordReceipt("work-0"))).data.content,
      ).toBe("Sensors can be sold for 10 coins each");
      yield* TestClock.setTime(603000);
      expect(
        (yield* tenant.respondDiscord(discordReceipt("new", 603000))).data
          .flags,
      ).toBe(0);
      expect(Rec.keys(fixture.snapshot().works)).toEqual(["new"]);
      expect(fixture.alarm()).toBe(1206000);
    }),
  );
  test(
    "a healthy duplicate waits beyond 500ms without polling and returns the committed public response",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      let reads = 0;

      const tenant = yield* fixture.construct("first", fixture.source.data, {
        ...fixture.store,
        read: Effect.suspend(() => {
          reads++;

          return fixture.store.read;
        }),
      });

      const entered = yield* Deferred.make<void>();
      fixture.source.respond(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.sleep(1200)),
          Effect.as(
            Response.json({
              data: [{ id: "sensors", name: "Sensors", value: 10 }],
            }),
          ),
        ),
      );

      const first = yield* tenant
        .respondDiscord(discordReceipt())
        .pipe(Effect.forkChild);

      yield* Deferred.await(entered);

      const duplicate = yield* tenant
        .respondDiscord(discordReceipt())
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(600);
      expect(fixture.snapshot().works.work?.kind).toBe("computing");
      yield* TestClock.adjust(600);
      const result = yield* Fiber.join(first);
      expect(yield* Fiber.join(duplicate)).toEqual(result);
      expect(reads).toBe(2);
      expect(result.data.flags).toBe(0);
      expect(fixture.source.calls).toHaveLength(1);
    }),
  );
  test(
    "Discord reconstruction commits private interruption and stale completion cannot replace it",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();
      const tenant = yield* fixture.construct();
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.source.respond(() =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(
            Response.json({
              data: [{ id: "sensors", name: "Sensors", value: 10 }],
            }),
          ),
        ),
      );

      const original = yield* tenant
        .respondDiscord(discordReceipt())
        .pipe(Effect.forkChild);

      yield* Deferred.await(entered);
      const reconstructed = yield* fixture.construct("new");

      const interrupted = yield* reconstructed.respondDiscord(
        discordReceipt("work", 100),
      );

      expect(interrupted).toEqual(discordResponse(friendlyFailure, true));
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(original)).toEqual(interrupted);
      expect(fixture.snapshot().works.work).toMatchObject({
        kind: "terminal",
        deadline: 3000,
      });
      expect(fixture.alarm()).toBe(603000);
    }),
  );
  test(
    "Discord common timeout occurs only at the first compute cutoff and removes invocation data",
    Effect.gen(function* () {
      const fixture = yield* tenantFixture();

      const tenant = yield* fixture.construct("first", {
        ...fixture.source.data,
        items: () => Effect.never,
      });

      const first = yield* tenant
        .respondDiscord(discordReceipt())
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(2350);
      expect(yield* Fiber.join(first)).toEqual(
        discordResponse(friendlyFailure, true),
      );
      expect(fixture.snapshot().works.work).toMatchObject({
        kind: "terminal",
        deadline: 3000,
      });
      expect(
        yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(
          fixture.snapshot(),
        ).pipe(Effect.orDie),
      ).not.toContain("invocation");
    }),
  );
});

test(
  "an expired computation lease leaves useful original budget for a new generation",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const entered = yield* Deferred.make<void>();

    const slow = yield* fixture.construct("first", {
      ...fixture.source.data,
      items: (params) =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.sleep(4500)),
          Effect.andThen(fixture.source.data.items(params)),
        ),
    });

    yield* slow.acceptTwitch(twitchReceipt());
    const running = yield* fixture.drain.pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    yield* TestClock.adjust(4500);
    yield* Fiber.join(running);
    expect(fixture.snapshot().works.work).toMatchObject({
      kind: "computing",
      deadline: 10000,
    });
    expect(fixture.sent).toHaveLength(0);
    expect(fixture.alarm()).toBe(4000);
    const recovered = yield* fixture.construct("second");
    yield* recovered.recover();
    expect(fixture.sent).toHaveLength(1);
    expect(fixture.sent[0]?.deadline).toBe(Deadline.make(10000));
    expect(fixture.sent[0]?.attemptId).toBe(AttemptId.make("work:0"));
  }),
);

test(
  "200 of the largest Discord replies are all accepted and stay replayable",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const tenant = yield* fixture.construct();
    fixture.source.body({
      data: [{ id: "sensors", name: Str.repeat(900)("😀"), value: 10 }],
    });

    for (let n = 0; n < 200; n++)
      expect(
        (yield* tenant.respondDiscord(discordReceipt(`large-${n}`))).data.flags,
      ).toBe(0);

    expect(encodedBytes(fixture.snapshot())).toBeGreaterThan(
      tenantPolicy.rowBytes,
    );
    const calls = fixture.source.calls.length;
    expect(
      (yield* tenant.respondDiscord(discordReceipt("large-0"))).data.flags,
    ).toBe(0);
    expect(fixture.source.calls).toHaveLength(calls);
    expect(Rec.keys(fixture.snapshot().works)).toHaveLength(200);
  }),
);

test(
  "a step writes only the work it changed",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const tenant = yield* fixture.construct();
    yield* tenant.respondDiscord(discordReceipt("first"));
    fixture.writes.length = 0;
    yield* tenant.respondDiscord(discordReceipt("second"));
    expect(fixture.writes).toEqual([
      "tenant:work:second",
      "tenant:meta",
      "tenant:work:second",
    ]);
  }),
);

test(
  "a tenant stored as one record moves to rows and keeps its replay records and pending work",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const before = yield* fixture.construct();
    yield* before.acceptTwitch(twitchReceipt("done"));
    yield* fixture.drain;
    yield* before.acceptTwitch(twitchReceipt("pending"));
    fixture.launches.length = 0;

    const record = yield* Schema.encodeEffect(TenantState)(fixture.snapshot());
    fixture.values.clear();
    fixture.values.set("tenant:v1", record);

    const after = yield* fixture.construct(
      "upgraded",
      fixture.source.data,
      yield* fixture.open,
    );

    expect(yield* after.acceptTwitch(twitchReceipt("done"))).toEqual({
      kind: "duplicate",
    });
    expect([...fixture.values.keys()].sort()).toEqual([
      "tenant:meta",
      "tenant:work:done",
      "tenant:work:pending",
    ]);
    yield* after.recover();
    expect(Arr.map(fixture.sent, (message) => message.attemptId)).toEqual([
      AttemptId.make("done:0"),
      AttemptId.make("pending:0"),
    ]);
    const restarted = yield* fixture.open;
    expect(yield* restarted.read).toEqual(fixture.snapshot());
  }),
);

test(
  "a failed write leaves memory matching storage",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const tenant = yield* fixture.construct();
    yield* tenant.respondDiscord(discordReceipt("kept"));
    const stored = fixture.snapshot();

    const failed = yield* fixture.store
      .update((state) => {
        const kept = state.works.kept;

        if (kept)
          state.works.kept = {
            ...kept,
            fingerprint: Str.repeat(tenantPolicy.rowBytes)("x"),
          };
        state.generation++;
      })
      .pipe(Effect.exit);

    expect(Exit.isFailure(failed)).toBeTrue();
    expect(fixture.snapshot()).toEqual(stored);
    expect(yield* fixture.store.read).toEqual(stored);
  }),
);

test(
  "Tenant preserves stale metadata provenance and rejects fully expired metadata and schedules through the real cache",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const tenant = yield* fixture.construct();
    yield* fixture.source.data.items({ id: "sensors", minimal: true });
    fixture.source.body({}, 503);
    yield* TestClock.setTime(86400000);
    expect(
      (yield* tenant.respondDiscord(discordReceipt("stale", 86400000))).data,
    ).toMatchObject({
      flags: 0,
      content: "Sensors can be sold for 10 coins each [Using cached data]",
    });
    yield* TestClock.setTime(604800001);
    expect(
      (yield* tenant.respondDiscord(discordReceipt("expired", 604800001))).data,
    ).toMatchObject({
      flags: 64,
      content:
        "Game data is temporarily unavailable. Please try again shortly.",
    });
    fixture.source.body({ data: [] });
    expect(
      (yield* tenant.respondDiscord({
        ...discordReceipt("schedule", 604800001),
        invocation: { command: "active", input: "" },
      })).data.content,
    ).toBe("No active events");
    fixture.source.body({}, 503);
    yield* TestClock.setTime(604860001);
    expect(
      (yield* tenant.respondDiscord({
        ...discordReceipt("schedule-expired", 604860001),
        invocation: { command: "active", input: "" },
      })).data.flags,
    ).toBe(64);
  }),
);

test(
  "all ten commands render exact public Discord and Twitch outputs through one real shared cache",
  Effect.gen(function* () {
    const fixture = yield* tenantFixture();
    const tenant = yield* fixture.construct();
    fixture.source.respond((url) =>
      Effect.succeed(
        Response.json({
          data: Str.endsWith("/traders")(url.pathname)
            ? {
                Apollo: [],
                Celeste: [],
                Lance: [],
                Shani: [{ id: "sensors", name: "Sensors", trader_price: 100 }],
                TianWen: [],
              }
            : Str.endsWith("/arcs")(url.pathname)
              ? [
                  {
                    id: "bastion",
                    name: "Bastion",
                    loot: [{ item: { id: "sensors", name: "Sensors" } }],
                  },
                ]
              : Str.endsWith("/events-schedule")(url.pathname)
                ? [
                    {
                      name: "Harvester",
                      map: "Dam",
                      startTime: 0,
                      endTime: 120000,
                    },
                    {
                      name: "Harvester",
                      map: "Spaceport",
                      startTime: 120000,
                      endTime: 240000,
                    },
                  ]
                : [
                    {
                      id: "sensors",
                      name: "Sensors",
                      value: 10,
                      loot_area: "Industrial",
                      recycle_components: [],
                      recycle_from: [],
                    },
                  ],
        }),
      ),
    );

    const cases = [
      ["buy", "sensors", "Sensors can be purchased from Shani for 100 cred."],
      ["loot", "bastion", "Bastions drop the following items: Sensors"],
      ["craft", "sensors", "Sensors cannot be crafted."],
      ["find", "sensors", "Sensors can be found in Industrial areas."],
      ["sell", "sensors", "Sensors can be sold for 10 coins each"],
      ["recycle", "sensors", "No items granted for recycling Sensors"],
      ["recycleto", "sensors", "No items recycle to Sensors"],
      ["event", "queen", "Harvester on Dam is active now (ends in 2m)"],
      ["active", "", "Harvester on Dam (ends in 2m)"],
      ["upcoming", "", "Harvester on Spaceport (starts in 2m)"],
    ] as const;

    for (const [command, input, text] of cases)
      expect(
        yield* tenant.respondDiscord({
          ...discordReceipt(command),
          invocation: { command, input },
        }),
      ).toEqual(discordResponse(text));
    expect(fixture.source.calls).toHaveLength(5);
    const twitchFixture = yield* tenantFixture();

    const twitch = yield* twitchFixture.construct(
      "twitch",
      fixture.source.data,
    );

    for (const [command, input] of cases) {
      yield* twitch.acceptTwitch({
        ...twitchReceipt(`twitch-${command}`),
        invocation: { command, input },
      });
      yield* twitchFixture.drain;
    }

    expect(Arr.map(twitchFixture.sent, (message) => message.text)).toEqual(
      Arr.map(cases, ([, , text]) => text),
    );
    expect(fixture.source.calls).toHaveLength(5);
  }),
);
