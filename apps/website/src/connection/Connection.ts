import { Command, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { CheckEnrollment, ConnectionCommands, LeaveChannel } from "./commands";
import { Reply, Session, canLeaveChannel } from "./domain";
import { ConnectionMessage, ConnectionModel } from "./message";
import { view } from "./view";

const checkEnrollment = () =>
  CheckEnrollment.make().pipe(
    Command.map((reply) => ConnectionMessage.CompletedCheck({ reply })),
  );

const leaveChannel = () =>
  LeaveChannel.make().pipe(
    Command.map((reply) => ConnectionMessage.CompletedLeave({ reply })),
  );

const refreshing = Session.match({
  Known: ({ status }) => Session.Known({ status, stale: false }),
  Checking: () => Session.Checking(),
  Absent: () => Session.Checking(),
  Unavailable: () => Session.Checking(),
});

/** Keeps the last known status on screen when a refresh could not confirm it. */
const unconfirmed = Session.match({
  Known: ({ status }) => Session.Known({ status, stale: true }),
  Checking: () => Session.Unavailable(),
  Absent: () => Session.Unavailable(),
  Unavailable: () => Session.Unavailable(),
});

const afterCheck = (session: Session, reply: Reply) =>
  Reply.match(reply, {
    Known: ({ status }) => Session.Known({ status, stale: false }),
    Absent: () => Session.Absent(),
    Unavailable: () => unconfirmed(session),
  });

const afterLeave = (session: Session, reply: Reply) =>
  Reply.match(reply, {
    Known: ({ status }) => Session.Known({ status, stale: false }),
    Absent: () => Session.Absent(),
    Unavailable: () => session,
  });

const mayLeave = Session.match({
  Known: ({ status }) => canLeaveChannel(status),
  Checking: () => false,
  Absent: () => false,
  Unavailable: () => false,
});

/**
 * Shows the browser session's channel connection. The status is private to the
 * browser, so the server renders the checking state and the request starts
 * after hydration. Leaving the page unmounts this component, which interrupts
 * either request.
 */
export const ConnectionNoDeps = Html.component({
  name: "Connection",
  model: ConnectionModel,
  message: ConnectionMessage,
}).make({
  init: ($) =>
    $.set({
      session: Session.Checking(),
      activity: "checking",
      confirmingLeave: false,
      leaveFailed: false,
    }).run(checkEnrollment()),
  update: {
    ClickedCheckStatus: ($) =>
      $.model.activity === "idle"
        ? $.evolve({ session: refreshing, activity: "checking" }).run(
            checkEnrollment(),
          )
        : $.model,
    RequestedLeaveDialog: ($, { open }) => $.evolve({ confirmingLeave: open }),
    ClickedLeaveChannel: ($) =>
      $.model.activity !== "leaving" && mayLeave($.model.session)
        ? $.evolve({
            session: refreshing,
            activity: "leaving",
            confirmingLeave: false,
            leaveFailed: false,
          })
            // A status read before the channel left would contradict the result.
            .run(Command.interrupt(CheckEnrollment))
            .run(leaveChannel())
        : $.model,
    CompletedCheck: ($, { reply }) =>
      $.model.activity === "checking"
        ? $.evolve({
            session: (session) => afterCheck(session, reply),
            activity: "idle",
          })
        : $.model,
    CompletedLeave: ($, { reply }) =>
      $.model.activity === "leaving"
        ? $.evolve({
            session: (session) => afterLeave(session, reply),
            activity: "idle",
            leaveFailed: Reply.guards.Unavailable(reply),
          })
        : $.model,
  },
  view,
});

export const Connection = ConnectionNoDeps.pipe(
  Component.provide(ConnectionCommands),
);
