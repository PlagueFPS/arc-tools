import { expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Layer, Option } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { CheckEnrollment, LeaveChannel } from "./commands";
import { ConnectionNoDeps } from "./Connection";
import { type EnrollmentStatus, Reply } from "./domain";

const { role } = HtmlLocator;

const left = Reply.Known({ status: { kind: "left", login: "raider" } });

/** Opens the page on `status`. Each Leave request takes the next reply. */
const opened = Effect.fnUntraced(function* (
  status: EnrollmentStatus,
  replies: ReadonlyArray<Reply>,
) {
  let requests = 0;

  const enrollment = Layer.mergeAll(
    CheckEnrollment.toLayer(() => Effect.succeed(Reply.Known({ status }))),
    LeaveChannel.toLayer(() =>
      Effect.sync(() =>
        Option.getOrElse(Arr.get(replies, requests++), () =>
          Reply.Unavailable(),
        ),
      ),
    ),
  );

  const page = yield* HtmlPlay.make(ConnectionNoDeps, {}).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- Each test scripts its own replies.
    Effect.provide(enrollment.pipe(Layer.provideMerge(TestHost.layer()))),
  );

  return { page, requests: () => requests };
});

const dialog = role("alertdialog", { name: "Leave your channel?" });

const leave = role("button", { name: "Leave channel" });

const confirm = Locator.inside(dialog, leave);

it.effect("Leave asks first, and staying sends nothing", () =>
  Effect.gen(function* () {
    const { page, requests } = yield* opened(
      { kind: "ready", login: "raider" },
      [left],
    );

    yield* page.click(leave);
    yield* page.expect(dialog).toExist();
    yield* page.click(role("button", { name: "Stay connected" }));
    expect(requests()).toBe(0);
    yield* page
      .expect(Locator.text("ARCToolsBot is ready in raider's Twitch chat."))
      .toExist();
  }),
);

it.effect.each<EnrollmentStatus>([
  { kind: "ready", login: "raider" },
  { kind: "recovering", login: "raider" },
  { kind: "attention-required", login: "raider", reason: "setup-required" },
])(
  "$kind lets an owner Leave, retry a lost response, and reconnect",
  (status) =>
    Effect.gen(function* () {
      const { page, requests } = yield* opened(status, [
        Reply.Unavailable(),
        left,
      ]);

      yield* page.click(leave);
      yield* page.click(confirm);
      yield* page.expect(role("alert")).toHaveText(/Try Leave channel again/);

      yield* page.click(leave);
      yield* page.click(confirm);
      expect(requests()).toBe(2);
      yield* page.expect(Locator.text("Your channel has left.")).toExist();
      yield* page.expect(leave).toBeAbsent();
      yield* page.expect(role("link", { name: /Connect Twitch/ })).toExist();
    }),
);
