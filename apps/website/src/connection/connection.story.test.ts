import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { Story } from "effect/ui/testing";

import { CheckEnrollment, LeaveChannel } from "./commands";
import { ConnectionNoDeps } from "./Connection";
import { type EnrollmentStatus, Reply, Session } from "./domain";
import { ConnectionMessage } from "./message";

const connection = Story.make(ConnectionNoDeps, {});

const known = (status: EnrollmentStatus) => Reply.Known({ status });

const ready = known({ kind: "ready", login: "raider" });

const left = known({ kind: "left", login: "raider" });

const { ClickedCheckStatus, ClickedLeaveChannel } = ConnectionMessage;

it.effect("opening the page checks once, and repeat clicks add nothing", () =>
  Effect.gen(function* () {
    const s = yield* connection;
    const opened = s.model;

    s.expectExact(CheckEnrollment)
      .send(ClickedCheckStatus())
      .expectExact(CheckEnrollment);
    expect(s.model).toEqual(opened);
    s.resolve(CheckEnrollment, ready);
  }),
);

it.effect("a refresh keeps the status on screen until the answer arrives", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, known({ kind: "pending" })).send(
      ClickedCheckStatus(),
    );
    expect(s.model.session).toEqual(
      Session.Known({ status: { kind: "pending" }, stale: false }),
    );
    s.resolve(CheckEnrollment, ready);
    expect(s.model.session).toEqual(
      Session.Known({
        status: { kind: "ready", login: "raider" },
        stale: false,
      }),
    );
  }),
);

it.effect("an unavailable refresh marks the status stale", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, ready)
      .send(ClickedCheckStatus())
      .resolve(CheckEnrollment, Reply.Unavailable());
    expect(s.model.session).toEqual(
      Session.Known({
        status: { kind: "ready", login: "raider" },
        stale: true,
      }),
    );
  }),
);

it.effect("an absent session clears the channel for good", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, known({ kind: "ready", login: "former" }))
      .send(ClickedCheckStatus())
      .resolve(CheckEnrollment, Reply.Absent());
    expect(s.model.session).toEqual(Session.Absent());
    s.send(ClickedCheckStatus()).resolve(CheckEnrollment, Reply.Unavailable());
    expect(s.model.session).toEqual(Session.Unavailable());
  }),
);

it.effect("Leave runs once and interrupts the check in flight", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, known({ kind: "recovering", login: "raider" }))
      .send(ClickedCheckStatus())
      .send(ClickedLeaveChannel())
      .expectExact(LeaveChannel);
    const leaving = s.model;

    s.send(ClickedLeaveChannel())
      .send(ClickedCheckStatus())
      // A check that finished just before the interrupt still has a message.
      .send(ConnectionMessage.CompletedCheck({ reply: ready }))
      .expectExact(LeaveChannel);
    expect(s.model).toEqual(leaving);
    s.resolve(LeaveChannel, left);
    expect(s.model.session).toEqual(
      Session.Known({
        status: { kind: "left", login: "raider" },
        stale: false,
      }),
    );
  }),
);

it.effect("a lost Leave response keeps the channel and allows a retry", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, ready)
      .send(ClickedLeaveChannel())
      .resolve(LeaveChannel, Reply.Unavailable());
    expect(s.model).toMatchObject({ activity: "idle", leaveFailed: true });
    s.send(ClickedLeaveChannel());
    expect(s.model.leaveFailed).toBe(false);
    s.resolve(LeaveChannel, left);
    expect(s.model.session).toMatchObject({ status: { kind: "left" } });
  }),
);

it.effect(
  "an unauthorized Leave clears the channel without checking again",
  () =>
    Effect.gen(function* () {
      const s = yield* connection;

      s.resolve(CheckEnrollment, ready)
        .send(ClickedLeaveChannel())
        .resolve(LeaveChannel, Reply.Absent())
        .expectNone();
      expect(s.model.session).toEqual(Session.Absent());
    }),
);

it.effect("a channel that is not connected cannot be left", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, known({ kind: "pending" }))
      .send(ClickedLeaveChannel())
      .expectNone();
  }),
);

it("no order of clicks and answers revives a channel after a 401", () => {
  const replies = [ready, Reply.Absent(), Reply.Unavailable()];

  const { closed } = Story.explore(
    ConnectionNoDeps,
    {},
    {
      messages: [ClickedCheckStatus(), ClickedLeaveChannel()],
      commands: [
        [CheckEnrollment, { success: () => replies }],
        [LeaveChannel, { success: () => [left, ...replies.slice(1)] }],
      ],
      invariant: ({ model, pending }) =>
        // One request at most, and it is the one the model claims.
        pending.length === (model.activity === "idle" ? 0 : 1),
      transition: ({ before, after, message }) =>
        Session.guards.Known(before.session) ||
        !Session.guards.Known(after.session) ||
        (ConnectionMessage.guards.CompletedCheck(message) &&
          Reply.guards.Known(message.reply)),
      depth: 12,
    },
  );

  expect(closed).toBe(true);
});
