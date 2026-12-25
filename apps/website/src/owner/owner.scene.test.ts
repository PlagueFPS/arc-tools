import { it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { CheckBot, RepairBot, SignOut } from "./commands";
import { type OwnerReport, Reply } from "./domain";
import { OwnerNoDeps } from "./Owner";

const { role } = HtmlLocator;

const { text } = Locator;

const page = HtmlScene.make(OwnerNoDeps, {});

const report: OwnerReport = {
  kind: "owner",
  login: "the_owner",
  bot: { login: "bot_account", state: "ready" },
  channels: [{ login: "streamer", state: "ready" }],
  authorizations: [],
};

const opened = Effect.fnUntraced(function* (changes: Partial<OwnerReport>) {
  const s = yield* page;

  return s.resolve(CheckBot, Reply.Known({ view: { ...report, ...changes } }));
});

const repair = role("button", { name: "Repair bot" });

const refresh = role("button", { name: "Check again" });

const signOut = role("button", { name: "Sign out" });

it.effect("a signed-out visitor can only sign in", () =>
  Effect.gen(function* () {
    const s = yield* page;

    s.expect(role("button", { name: "Checking…" }))
      .toBeDisabled()
      .resolve(CheckBot, Reply.Absent())
      .expect(role("link", { name: "Sign in with Twitch" }))
      .toHaveAttributes({ href: "/oauth/twitch/owner", rel: "external" })
      .expect(repair)
      .toBeAbsent()
      .expect(signOut)
      .toBeAbsent();
  }),
);

it.effect("another account sees its own ID and no controls", () =>
  Effect.gen(function* () {
    const s = yield* page;

    s.resolve(
      CheckBot,
      Reply.Known({ view: { kind: "not-owner", login: "other", id: "43" } }),
    )
      .expect(text("as other (user ID 43)", { exact: false }))
      .toExist()
      .expect(role("link", { name: "Use another account" }))
      .toExist()
      .expect(repair)
      .toBeAbsent()
      .click(signOut)
      .resolve(SignOut, Reply.Absent())
      .expect(text("Sign in to continue."))
      .toExist();
  }),
);

it.effect("the owner sees the bot and each channel", () =>
  Effect.gen(function* () {
    const s = yield* opened({
      channels: [
        { login: "streamer", state: "ready" },
        { login: "other", state: "authorization-required" },
      ],
    });

    s.expect(text("Some channels need a look."))
      .toExist()
      .expect(text("1 of 2 channels", { exact: false }))
      .toExist()
      .expect(text("Needs the streamer to connect again"))
      .toExist()
      .expect(repair)
      .toBeDisabled(false);
  }),
);

it.effect("a repair offers the access Twitch needs, then finishes", () =>
  Effect.gen(function* () {
    const s = yield* opened({
      bot: { login: "bot_account", state: "authorization-required" },
    });

    const url = "https://id.twitch.tv/oauth2/authorize?state=setup";

    s.expect(text("The bot needs access."))
      .toExist()
      .click(repair)
      .expect(refresh)
      .toBeDisabled()
      .resolve(
        RepairBot,
        Reply.Known({
          view: {
            ...report,
            authorizations: [{ login: "bot_account", role: "bot", url }],
          },
        }),
      )
      .expect(role("link", { name: /Approve bot_account/ }))
      .toHaveAttributes({
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
      })
      .click(repair)
      .resolve(RepairBot, Reply.Known({ view: report }))
      .expect(text("Everything is ready."))
      .toExist()
      .expect(text("Repair finished.", { exact: false }))
      .toExist();
  }),
);

it.effect("failures keep the last view and say what happened", () =>
  Effect.gen(function* () {
    const s = yield* opened({});

    s.click(repair)
      .resolve(RepairBot, Reply.Unavailable())
      .expect(role("alert"))
      .toExist()
      .expect(text("Everything is ready."))
      .toExist()
      .click(refresh)
      .resolve(CheckBot, Reply.Unavailable())
      .expect(text("This is what it last reported.", { exact: false }))
      .toExist()
      .click(refresh)
      .resolve(CheckBot, Reply.Absent())
      .expect(text("Sign in to continue."))
      .toExist();
  }),
);
