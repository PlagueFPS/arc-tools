/* oxlint-disable effecttsgo/strict-effect-provide -- Each isolated test or fixture is an entry point that owns its injected layer scope. */
import { describe, expect } from "bun:test";

import * as Test from "@alchemy.run/test/Bun";
import {
  Predicate,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Array as Arr,
  String as Str,
  Schema,
} from "effect";
import { TestClock } from "effect/testing";

import { dataFromReader, makeCache } from "../src/cache.js";
import { getItem } from "../src/items.js";
import { ItemAPIResponse } from "../src/schema.js";
import { cacheKey, cachePolicy } from "../src/source.js";
import { makeFixture, SourceFailure } from "./cache-fixture.js";

const { test: effectTest } = Test.make({ providers: Layer.empty });

const test = <E>(name: string, effect: Effect.Effect<void, E>) =>
  effectTest(name, effect.pipe(Effect.provide(TestClock.layer())));

const itemQuery = { resource: "items", params: { id: "sensors" } } as const;

const changed = {
  data: [{ id: "sensors", name: "New sensors", value: 20, future: "accepted" }],
  future: {},
};

const day = 86_400_000;

describe("persistent cache policy", () => {
  test(
    "cold reads, hits and the exact 24 hour edge use validated source data",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const cold = yield* fixture.cache.read(itemQuery);
      expect(cold.provenance).toEqual({ freshness: "fresh", fetchedAt: 0 });
      fixture.body(changed);
      yield* TestClock.setTime(day - 1);
      expect(yield* fixture.cache.read(itemQuery)).toEqual(cold);
      expect(fixture.calls).toHaveLength(1);
      yield* TestClock.setTime(day);
      const refresh = yield* fixture.cache.read(itemQuery);
      expect(refresh.provenance).toEqual({
        freshness: "fresh",
        fetchedAt: day,
      });
      expect(
        (yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.toEncoded(ItemAPIResponse)),
          { onExcessProperty: "error" },
        )(refresh.body).pipe(Effect.orDie)).data[0],
      ).toEqual({
        id: "sensors",
        name: "New sensors",
        value: 20,
      });
      expect(fixture.calls).toHaveLength(2);
    }),
  );

  for (const [name, body, status] of [
    ["status", changed, 503],
    [
      "schema",
      { data: [{ id: "sensors", name: "Broken", value: "wrong" }] },
      200,
    ],
    ["missing field", { data: [{ id: "sensors", value: 1 }] }, 200],
    ["parse", "not JSON", 200],
  ] as const) {
    test(
      `${name} failure preserves data and successful timestamp through persistent cooldown and day seven`,
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const original = yield* fixture.cache.read(itemQuery);

        if (name === "parse")
          fixture.respond(() => Effect.succeed(new Response("not JSON")));
        else fixture.body(body, status);
        yield* TestClock.setTime(day);
        const fallback = yield* fixture.cache.read(itemQuery);
        expect(fallback.body).toBe(original.body);
        expect(fallback.provenance).toEqual({
          freshness: "fallback",
          fetchedAt: 0,
        });
        const reconstructed = yield* fixture.reconstruct;
        yield* TestClock.setTime(day + 59_999);
        expect(yield* reconstructed.read(itemQuery)).toEqual(fallback);
        expect(fixture.calls).toHaveLength(2);
        yield* TestClock.setTime(day + 60_000);
        expect(yield* reconstructed.read(itemQuery)).toEqual(fallback);
        expect(fixture.calls).toHaveLength(3);
        yield* TestClock.setTime(7 * day);
        expect(yield* reconstructed.read(itemQuery)).toEqual(fallback);
        yield* TestClock.setTime(7 * day + 1);

        const failure = yield* reconstructed
          .read(itemQuery)
          .pipe(Effect.result);

        expect(failure._tag).toBe("Failure");

        if (Predicate.isTagged(failure, "Failure"))
          expect(failure.failure.message).toBe(
            "Game data is temporarily unavailable. Please try again shortly.",
          );
        expect(fixture.calls).toHaveLength(4);
      }),
    );
  }

  test(
    "network failure, missing fallback and a reconstructed failed cold read have a bounded cooldown",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.respond(() =>
        Effect.fail(new SourceFailure({ message: "fixture disconnect" })),
      );
      const result = yield* fixture.cache.read(itemQuery).pipe(Effect.result);
      expect(result._tag).toBe("Failure");

      if (Predicate.isTagged(result, "Failure"))
        expect(result.failure.reason).toBe("source");
      const reconstructed = yield* fixture.reconstruct;
      expect(
        (yield* reconstructed.read(itemQuery).pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(fixture.calls).toHaveLength(1);
      yield* TestClock.setTime(60_000);
      fixture.body(changed);
      expect((yield* reconstructed.read(itemQuery)).provenance.fetchedAt).toBe(
        60_000,
      );
      expect(fixture.calls).toHaveLength(2);
    }),
  );

  test(
    "null, omitted, Some, None and empty source results survive schema encoding and reconstruction",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.body({
        data: [
          {
            id: "a",
            name: "A",
            value: 10,
            workbench: null,
            components: [{ quantity: 2, component: { id: "c", name: "C" } }],
          },
          { id: "b", name: "B", value: 0, loot_area: "Industrial" },
        ],
      });

      const original = yield* fixture.data.items({
        id: "a",
        includeComponents: true,
      });

      const reconstructed = dataFromReader((yield* fixture.reconstruct).read);

      const result = yield* reconstructed.items({
        includeComponents: true,
        id: "a",
      });

      expect(result).toEqual(original);
      expect(result.value[0]?.workbench).toEqual(Option.none());
      expect(result.value[0]?.components).toEqual(
        Option.some([{ quantity: 2, component: { id: "c", name: "C" } }]),
      );
      expect(result.value[1]?.loot_area).toEqual(Option.some("Industrial"));
      fixture.body({ data: [] });
      expect(
        yield* getItem({ id: "empty" }).pipe(Effect.provide(fixture.layer)),
      ).toEqual(Option.none());
      expect(
        yield* getItem({ id: "empty" }).pipe(Effect.provide(fixture.layer)),
      ).toEqual(Option.none());
      fixture.body({ data: [{ id: "arc", name: "Arc", loot: null }] });
      expect((yield* fixture.data.arcs({ id: "arc" })).value[0]?.loot).toEqual(
        Option.none(),
      );
      fixture.body({ data: [{ id: "arc", name: "Arc", loot: [] }] });
      expect(
        (yield* fixture.data.arcs({ id: "empty-loot" })).value[0]?.loot,
      ).toEqual(Option.some([]));
      expect(fixture.calls).toHaveLength(4);
    }),
  );

  test(
    "endpoint, ID, search, flags, limit and encoding version distinguish canonical keys",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();

      const queries = [
        itemQuery,
        { resource: "items", params: { search: "sensors" } },
        {
          resource: "items",
          params: { id: "sensors", includeComponents: true },
        },
        {
          resource: "items",
          params: { id: "sensors", includeComponents: false },
        },
        { resource: "items", params: { id: "sensors", minimal: true } },
        { resource: "items", params: { id: "sensors", minimal: false } },
        { resource: "items", params: { id: "sensors", limit: 1 } },
        { resource: "items", params: { id: "sensors", limit: 2 } },
        { resource: "arcs", params: { id: "sensors", includeLoot: true } },
        { resource: "arcs", params: { id: "sensors", includeLoot: false } },
      ] as const;

      expect(Arr.dedupe(Arr.map(queries, cacheKey)).length).toBe(
        queries.length,
      );
      expect(cacheKey(itemQuery)).toBe("v1:json:/items?id=sensors");
      expect(
        cacheKey({
          resource: "items",
          params: { minimal: true, id: "sensors" },
        }),
      ).toBe(cacheKey(queries[4]));

      for (const query of queries.slice(0, 8)) yield* fixture.cache.read(query);
      expect(fixture.calls).toHaveLength(8);
    }),
  );

  test(
    "query and entry limits preserve usable fallback and fully expired entries are reclaimed",
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        policy: {
          ...cachePolicy,
          maxCacheBytes: 256,
          maxEntryBytes: 256,
        },
      });

      const original = yield* fixture.cache.read(itemQuery);
      expect(
        (yield* fixture.cache
          .read({
            resource: "items",
            params: { id: Str.repeat(257)("x") },
          })
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(
        (yield* fixture.cache
          .read({ resource: "items", params: { limit: 101 } })
          .pipe(Effect.result))._tag,
      ).toBe("Failure");
      expect(fixture.calls).toHaveLength(1);
      yield* TestClock.setTime(day);
      fixture.body({
        data: [{ id: "sensors", name: Str.repeat(300)("x"), value: 10 }],
      });
      const fallback = yield* fixture.cache.read(itemQuery);
      expect(fallback.body).toBe(original.body);
      expect(fallback.provenance.fetchedAt).toBe(0);
      fixture.body(changed);
      yield* TestClock.setTime(7 * day + 1);
      yield* fixture.cache.read({ resource: "items", params: { id: "other" } });
      expect((yield* fixture.storage.entries).size).toBe(1);
    }),
  );

  test(
    "same-key refreshes coalesce while independent keys progress",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.respond((url) =>
        url.searchParams.get("id") === "sensors"
          ? Effect.gen(function* () {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);

              return Response.json(changed);
            })
          : Effect.succeed(Response.json(changed)),
      );
      const first = yield* fixture.cache.read(itemQuery).pipe(Effect.forkChild);
      yield* Deferred.await(started);

      const second = yield* fixture.cache
        .read(itemQuery)
        .pipe(Effect.forkChild);

      const independent = yield* fixture.cache.read({
        resource: "items",
        params: { id: "other" },
      });

      expect(independent.provenance.freshness).toBe("fresh");
      expect(fixture.calls).toHaveLength(2);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(second)).toEqual(yield* Fiber.join(first));
      expect(fixture.calls).toHaveLength(2);
    }),
  );

  test(
    "storage generations fence late completions after reset and engine reconstruction",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.respond(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);

          return Response.json({
            data: [{ id: "sensors", name: "Old", value: 1 }],
          });
        }),
      );

      const first = yield* fixture.cache
        .read(itemQuery)
        .pipe(Effect.result, Effect.forkChild);

      yield* Deferred.await(started);
      yield* fixture.cache.reset;
      fixture.body(changed);
      const reconstructed = yield* fixture.reconstruct;
      const newer = yield* reconstructed.read(itemQuery);
      yield* Deferred.succeed(release, undefined);
      const late = yield* Fiber.join(first);
      expect(late._tag).toBe("Failure");

      if (Predicate.isTagged(late, "Failure"))
        expect(late.failure.reason).toBe("superseded");
      expect(yield* reconstructed.read(itemQuery)).toEqual(newer);
      expect(
        (yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.toEncoded(ItemAPIResponse)),
          { onExcessProperty: "error" },
        )(newer.body).pipe(Effect.orDie)).data[0]?.name,
      ).toBe("New sensors");
    }),
  );

  test(
    "schedule expires exactly at 60 seconds, never serves expired fallback and persists failure cooldown",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.body({
        data: [
          { name: "Harvester", map: "Dam", startTime: 0, endTime: 120_000 },
        ],
      });
      const original = yield* fixture.data.events;
      yield* TestClock.setTime(59_999);
      expect(yield* fixture.data.events).toEqual(original);
      fixture.body({ error: "offline" }, 503);
      yield* TestClock.setTime(60_000);
      expect((yield* fixture.data.events.pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      const reconstructed = dataFromReader((yield* fixture.reconstruct).read);
      yield* TestClock.setTime(60_001);
      expect((yield* reconstructed.events.pipe(Effect.result))._tag).toBe(
        "Failure",
      );
      expect(fixture.calls).toHaveLength(2);
    }),
  );
  test(
    "a body over the source byte limit cannot replace valid data even when its consumed fields are compatible",
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        policy: { ...cachePolicy, maxBodyBytes: 256 },
      });

      const original = yield* fixture.cache.read(itemQuery);
      yield* TestClock.setTime(day);
      fixture.body({
        data: [{ id: "sensors", name: "Changed", value: 20 }],
        unused: Str.repeat(300)("x"),
      });
      const stale = yield* fixture.cache.read(itemQuery);
      expect(stale.body).toBe(original.body);
      expect(stale.provenance).toEqual({ freshness: "fallback", fetchedAt: 0 });
    }),
  );

  test(
    "a full cache evicts empty lookups first, then the oldest, and never the shared resources",
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        policy: { ...cachePolicy, maxKeys: 4 },
      });

      const lookup = (id: string) =>
        fixture.cache.read({ resource: "items", params: { id } });

      const stored = Effect.map(fixture.storage.entries, (rows) =>
        Arr.map([...rows.keys()], (key) =>
          Str.replace(/^entry:v1:json:\/(items\?id=)?/, "")(key),
        ),
      );

      fixture.body({
        data: { Apollo: [], Celeste: [], Lance: [], Shani: [], TianWen: [] },
      });
      yield* fixture.cache.read({ resource: "traders" });
      fixture.body(changed);
      yield* lookup("oldest");
      yield* lookup("newer");
      fixture.body({ data: [] });
      yield* lookup("typo");
      fixture.body(changed);
      yield* lookup("first");
      expect(yield* stored).toEqual(["traders", "oldest", "newer", "first"]);
      yield* lookup("second");
      expect(yield* stored).toEqual(["traders", "newer", "first", "second"]);
      fixture.body({ data: [] });

      for (const id of Arr.makeBy(20, (index) => `typo-${index}`))
        yield* lookup(id);
      yield* fixture.cache.read({ resource: "events-schedule" });
      expect(yield* stored).toContain("events-schedule");
      expect(yield* stored).toContain("traders");
      expect((yield* fixture.storage.entries).size).toBe(4);
    }),
  );

  test(
    "a lookup that is still refreshing is not evicted",
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        policy: { ...cachePolicy, maxKeys: 1 },
      });

      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.respond(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);

          return Response.json(changed);
        }),
      );
      const first = yield* fixture.cache.read(itemQuery).pipe(Effect.forkChild);
      yield* Deferred.await(started);

      const refused = yield* fixture.cache
        .read({ resource: "items", params: { id: "other" } })
        .pipe(Effect.flip);

      expect(refused.reason).toBe("capacity");
      yield* Deferred.succeed(release, undefined);
      expect((yield* Fiber.join(first)).provenance.freshness).toBe("fresh");
    }),
  );

  test(
    "a new value evicts older ones to stay within the total byte limit",
    Effect.gen(function* () {
      const fixture = yield* makeFixture({
        policy: { ...cachePolicy, maxCacheBytes: 100 },
      });

      yield* fixture.cache.read(itemQuery);
      yield* fixture.cache.read({ resource: "items", params: { id: "other" } });
      expect([...(yield* fixture.storage.entries).keys()]).toEqual([
        "entry:v1:json:/items?id=other",
      ]);
      expect(fixture.calls).toHaveLength(2);
    }),
  );

  test(
    "an empty result is checked again after an hour and still covers an outage",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      fixture.body({ data: [] });
      const empty = yield* fixture.cache.read(itemQuery);
      yield* TestClock.setTime(cachePolicy.emptyFreshMs - 1);
      yield* fixture.cache.read(itemQuery);
      expect(fixture.calls).toHaveLength(1);
      yield* TestClock.setTime(cachePolicy.emptyFreshMs);
      fixture.body({}, 503);
      expect(yield* fixture.cache.read(itemQuery)).toEqual({
        body: empty.body,
        provenance: { freshness: "fallback", fetchedAt: 0 },
      });
      yield* TestClock.setTime(
        cachePolicy.emptyFreshMs + cachePolicy.retryCooldownMs,
      );
      fixture.body(changed);
      const found = yield* fixture.cache.read(itemQuery);
      expect(found.body).toContain("New sensors");
      yield* TestClock.setTime(2 * cachePolicy.emptyFreshMs + 60_000);
      expect(yield* fixture.cache.read(itemQuery)).toEqual(found);
    }),
  );

  test(
    "misses read the stored rows once and rows from before empty results were marked stay readable",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* fixture.storage.put("entry:v1:json:/items?id=legacy", {
        generation: 1,
        schedule: false,
        value: { body: '{"data":[]}', bytes: 11, fetchedAt: 0 },
        retryAt: 0,
        leaseUntil: 0,
      });
      let scans = 0;

      const cache = yield* makeCache({
        ...fixture.storage,
        entries: Effect.suspend(() => {
          scans++;

          return fixture.storage.entries;
        }),
      }).pipe(Effect.provide(fixture.source));

      const legacy = yield* cache.read({
        resource: "items",
        params: { id: "legacy" },
      });

      expect(legacy.body).toBe('{"data":[]}');

      for (const id of ["a", "b", "c"])
        yield* cache.read({ resource: "items", params: { id } });
      expect(fixture.calls).toHaveLength(3);
      expect(scans).toBe(1);
    }),
  );

  test(
    "persisted refresh leases survive interrupted execution and permit retry after the lease expires",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fixture.respond(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);

          return Response.json({
            data: [{ id: "sensors", name: "Interrupted", value: 1 }],
          });
        }),
      );

      const first = yield* fixture.cache
        .read(itemQuery)
        .pipe(Effect.result, Effect.forkChild);

      yield* Deferred.await(started);
      const reconstructed = yield* fixture.reconstruct;
      const busy = yield* reconstructed.read(itemQuery).pipe(Effect.result);
      expect(busy._tag).toBe("Failure");

      if (Predicate.isTagged(busy, "Failure"))
        expect(busy.failure.reason).toBe("refreshing");
      expect(fixture.calls).toHaveLength(1);
      yield* Fiber.interrupt(first);
      fixture.body(changed);
      yield* TestClock.setTime(cachePolicy.sourceTimeoutMs + 1_000);
      const newer = yield* reconstructed.read(itemQuery);
      expect(
        (yield* Schema.decodeEffect(
          Schema.fromJsonString(Schema.toEncoded(ItemAPIResponse)),
          { onExcessProperty: "error" },
        )(newer.body).pipe(Effect.orDie)).data[0]?.name,
      ).toBe("New sensors");
      expect(yield* reconstructed.read(itemQuery)).toEqual(newer);
    }),
  );
  test(
    "a timed-out source preserves fallback and starts persistent cooldown without changing its successful age",
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const original = yield* fixture.cache.read(itemQuery);
      yield* TestClock.setTime(day);
      const started = yield* Deferred.make<void>();
      fixture.respond(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);

          return yield* Effect.never;
        }),
      );

      const refresh = yield* fixture.cache
        .read(itemQuery)
        .pipe(Effect.forkChild);

      yield* Deferred.await(started);
      yield* TestClock.adjust(cachePolicy.sourceTimeoutMs);
      const stale = yield* Fiber.join(refresh);
      expect(stale).toEqual({
        body: original.body,
        provenance: { freshness: "fallback", fetchedAt: 0 },
      });
      const reconstructed = yield* fixture.reconstruct;
      expect(yield* reconstructed.read(itemQuery)).toEqual(stale);
      expect(fixture.calls).toHaveLength(2);
    }),
  );
});
