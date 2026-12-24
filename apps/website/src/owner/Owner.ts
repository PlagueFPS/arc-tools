import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { CheckBot, OwnerCommands, RepairBot, SignOut } from "./commands";
import { Reply, Session } from "./domain";
import { OwnerMessage, OwnerModel } from "./message";
import { view } from "./view";

const checkBot = () =>
  CheckBot.make().pipe(
    Command.map((reply) => OwnerMessage.CompletedCheck({ reply })),
  );

const repairBot = () =>
  RepairBot.make().pipe(
    Command.map((reply) => OwnerMessage.CompletedRepair({ reply })),
  );

const signOut = () =>
  SignOut.make().pipe(
    Command.map((reply) => OwnerMessage.CompletedSignOut({ reply })),
  );

/** Keeps the last known view on screen when a refresh could not confirm it. */
const unconfirmed = Session.match({
  Known: ({ view }) => Session.Known({ view, stale: true }),
  Checking: () => Session.Unavailable(),
  Absent: () => Session.Unavailable(),
  Unavailable: () => Session.Unavailable(),
});

const afterReply = (session: Session, reply: Reply) =>
  Reply.match(reply, {
    Known: ({ view }) => Session.Known({ view, stale: false }),
    Absent: () => Session.Absent(),
    Unavailable: () => unconfirmed(session),
  });

/**
 * Shows the owner how the bot and its channels are doing. The view is private,
 * so the server renders the checking state and the request starts after
 * hydration.
 */
export const OwnerNoDeps = Html.component({
  name: "Owner",
  model: OwnerModel,
  message: OwnerMessage,
}).make({
  init: ($) =>
    $.set({
      session: Session.Checking(),
      activity: "checking",
      outcome: "none",
    }).run(checkBot()),
  update: {
    ClickedRefresh: ($) =>
      $.model.activity === "idle"
        ? $.evolve({ activity: "checking", outcome: "none" }).run(checkBot())
        : $.model,
    ClickedRepair: ($) =>
      $.model.activity === "idle"
        ? $.evolve({ activity: "repairing", outcome: "none" }).run(repairBot())
        : $.model,
    ClickedSignOut: ($) =>
      $.model.activity === "idle"
        ? $.evolve({ activity: "signing-out", outcome: "none" }).run(signOut())
        : $.model,
    CompletedCheck: ($, { reply }) =>
      $.evolve({
        session: (session) => afterReply(session, reply),
        activity: "idle",
      }),
    CompletedRepair: ($, { reply }) =>
      $.evolve({
        // A failed repair says nothing about the view already on screen.
        session: (session) =>
          Reply.guards.Unavailable(reply)
            ? session
            : afterReply(session, reply),
        activity: "idle",
        outcome: Reply.match(reply, {
          Known: () => "repaired" as const,
          Absent: () => "none" as const,
          Unavailable: () => "repair-failed" as const,
        }),
      }),
    CompletedSignOut: ($, { reply }) =>
      $.evolve({
        session: (session) =>
          Reply.guards.Absent(reply) ? Session.Absent() : session,
        activity: "idle",
        outcome: Reply.guards.Absent(reply) ? "none" : "sign-out-failed",
      }),
  },
  view,
});

export const Owner = OwnerNoDeps.pipe(Component.provide(OwnerCommands));
