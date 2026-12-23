import { EnrollmentFailure } from "@arctools/twitch/enrollment";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { CheckEnrollment, LeaveChannel } from "./commands";
import { ConnectionNoDeps } from "./Connection";
import { type EnrollmentStatus, Reply, guidance } from "./domain";

const { role } = HtmlLocator;

const { text } = Locator;

const connection = HtmlScene.make(ConnectionNoDeps, {});

const known = (status: EnrollmentStatus) => Reply.Known({ status });

const opened = Effect.fnUntraced(function* (status: EnrollmentStatus) {
  const s = yield* connection;

  return s.resolve(CheckEnrollment, known(status));
});

const connect = role("link", { name: /Connect Twitch/ });

const check = role("button", { name: "Check status" });

const leave = role("button", { name: "Leave channel" });

const leaving = role("button", { name: "Leaving…" });

it.effect(
  "checking disables refresh, then a missing session offers Twitch",
  () =>
    Effect.gen(function* () {
      const s = yield* connection;

      s.expect(role("button", { name: "Checking…" }))
        .toBeDisabled()
        .expect(connect)
        .toBeAbsent()
        .resolve(CheckEnrollment, Reply.Absent())
        .expect(text("Start with Twitch."))
        .toExist()
        .expect(connect)
        .toHaveAttributes({ href: "/oauth/twitch/enroll", rel: "external" });
    }),
);

it.effect("pending offers refresh only, then ready names the channel", () =>
  Effect.gen(function* () {
    const s = yield* opened({ kind: "pending" });

    s.expect(text("Almost ready."))
      .toExist()
      .expect(connect)
      .toBeAbsent()
      .click(check)
      .expect(text("Almost ready."))
      .toExist()
      .resolve(CheckEnrollment, known({ kind: "ready", login: "raider" }))
      .expect(text("ARCToolsBot is ready in raider's Twitch chat."))
      .toExist()
      .expect(text("!find sensors"))
      .toExist();
  }),
);

it.effect("a failed request can be retried", () =>
  Effect.gen(function* () {
    const s = yield* connection;

    s.resolve(CheckEnrollment, Reply.Unavailable())
      .expect(text("We couldn't check just now."))
      .toExist()
      .expect(connect)
      .toBeAbsent()
      .expect(check)
      .toBeDisabled(false)
      .click(check)
      .resolve(CheckEnrollment, known({ kind: "pending" }))
      .expect(text("Almost ready."))
      .toExist();
  }),
);

it.effect.each(EnrollmentFailure.literals)(
  "enrollment failure %s gives honest guidance",
  (reason) =>
    Effect.gen(function* () {
      const s = yield* opened({ kind: "failed", reason });

      s.expect(text(guidance(reason)))
        .toExist()
        .expect(check)
        .toExist();
    }),
);

it.effect("a failed refresh labels the status as last known", () =>
  Effect.gen(function* () {
    const s = yield* opened({ kind: "ready", login: "raider" });

    s.click(check)
      .resolve(CheckEnrollment, Reply.Unavailable())
      .expect(text("ARCToolsBot is ready in raider's Twitch chat."))
      .toExist()
      .expect(text("The last known status is shown", { exact: false }))
      .toExist();
  }),
);

it.effect.each(["ready", "recovering"] as const)(
  "%s lets an owner Leave, retry a lost response, and reconnect",
  (kind) =>
    Effect.gen(function* () {
      const s = yield* opened({ kind, login: "raider" });

      s.click(leave)
        .expect(leaving)
        .toBeDisabled()
        .expect(check)
        .toBeDisabled()
        .resolve(LeaveChannel, Reply.Unavailable())
        .expect(role("alert"))
        .toHaveText(/Try Leave channel again/)
        .click(leave)
        .resolve(LeaveChannel, known({ kind: "left", login: "raider" }))
        .expect(text("Your channel has left."))
        .toExist()
        .expect(leave)
        .toBeAbsent()
        .expect(connect)
        .toExist();
    }),
);

it.effect.each([
  {
    reason: "sender-authorization-required",
    copy: "operator",
    reconnect: false,
  },
  {
    reason: "broadcaster-authorization-required",
    copy: "Connect again",
    reconnect: true,
  },
  { reason: "ingress-required", copy: "callback", reconnect: false },
  { reason: "setup-required", copy: "setup", reconnect: false },
] as const)(
  "$reason explains the action and still lets the owner Leave",
  ({ reason, copy, reconnect }) =>
    Effect.gen(function* () {
      const s = yield* opened({
        kind: "attention-required",
        login: "raider",
        reason,
      });

      s.expect(text("Action required.")).toExist();
      s.expect(text(copy, { exact: false })).toExist();
      s.expect(connect).toHaveCount(reconnect ? 1 : 0);
      s.click(leave)
        .expect(leaving)
        .toBeDisabled()
        .expect(connect)
        .toBeAbsent()
        .resolve(LeaveChannel, known({ kind: "left", login: "raider" }))
        .expect(text("Your channel has left."))
        .toExist();
    }),
);
