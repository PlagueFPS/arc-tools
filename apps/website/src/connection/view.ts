import { Match } from "effect";
import type { Html } from "effect/ui/html";

import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { AppRoute } from "../routes";
import { ConnectLink, Eyebrow, contentPage, pageTitle } from "../view/shared";
import {
  type EnrollmentStatus,
  Session,
  attentionMessage,
  canLeaveChannel,
  canReconnect,
  guidance,
} from "./domain";
import { ConnectionMessage, type ConnectionModel } from "./message";

type Builder = Html.H<ConnectionMessage>;

const Heading = (
  h: Builder,
  options: {
    readonly label: string;
    readonly title: string;
    readonly copy: string;
  },
) =>
  h.div(
    Eyebrow(h).children(options.label),
    h.h2
      .class("my-[14px] font-heading text-[28px] tracking-[-1px]")
      .children(options.title),
    h.p
      .class("max-w-[550px] text-sm leading-[1.9] text-muted-foreground")
      .children(options.copy),
  );

const ChannelStatus = (h: Builder, status: EnrollmentStatus) =>
  Match.value(status).pipe(
    Match.discriminatorsExhaustive("kind")({
      pending: () =>
        Heading(h, {
          label: "CONNECTION IN PROGRESS",
          title: "Almost ready.",
          copy: "Your connection is still being verified. If Twitch authorization is open in another tab, finish there first. Then check your status again.",
        }),
      failed: ({ reason }) =>
        Heading(h, {
          label: "CONNECTION NEEDS ATTENTION",
          title: "Let's get you connected.",
          copy: guidance(reason),
        }),
      left: ({ login }) =>
        Heading(h, {
          label: "CHANNEL LEFT",
          title: "Your channel has left.",
          copy: `ARCToolsBot has left ${login}'s Twitch chat. Connect again whenever you are ready.`,
        }),
      recovering: ({ login }) =>
        Heading(h, {
          label: "CHAT UNAVAILABLE",
          title: "Reconnecting automatically.",
          copy: `ARCToolsBot is reconnecting to ${login}'s Twitch chat. New commands will resume when Twitch confirms access.`,
        }),
      "attention-required": ({ reason }) =>
        Heading(h, {
          label: "CONNECTION NEEDS ATTENTION",
          title: "Action required.",
          copy: attentionMessage(reason),
        }),
      ready: ({ login }) =>
        h.div(
          Heading(h, {
            label: "CHANNEL CONNECTED",
            title: "You're raid ready.",
            copy: `ARCToolsBot is ready in ${login}'s Twitch chat.`,
          }),
          h.div
            .class(
              "mt-[25px] flex flex-wrap gap-[15px] rounded border border-border bg-muted p-[18px]",
            )
            .children(
              h.span
                .class("self-center text-[9px] tracking-[1.2px]")
                .children("TRY IT IN YOUR CHAT"),
              h.code.class("text-sm text-foreground").children("!find sensors"),
            ),
        ),
    }),
  );

const SessionStatus = (h: Builder, session: Session) =>
  Session.match(session, {
    Checking: () =>
      Heading(h, {
        label: "CHECKING CONNECTION",
        title: "Getting your status…",
        copy: "Checking the connection session in this browser.",
      }),
    Absent: () =>
      Heading(h, {
        label: "NO CONNECTION SESSION",
        title: "Start with Twitch.",
        copy: "There is no connection session in this browser. Connect your channel, or return using the browser where you started.",
      }),
    Unavailable: () =>
      Heading(h, {
        label: "STATUS UNAVAILABLE",
        title: "We couldn't check just now.",
        copy: "Your connection status could not be loaded. Check again in a moment. This does not mean your channel has disconnected.",
      }),
    Known: ({ status, stale }) =>
      h.div(
        ChannelStatus(h, status),
        stale &&
          h.p
            .class("mt-5 text-[13px] leading-[1.8] text-foreground")
            .children(
              "Status could not be refreshed. The last known status is shown. Check again in a moment.",
            ),
      ),
  });

const needsReconnect = Match.type<EnrollmentStatus>().pipe(
  Match.discriminators("kind")({
    left: () => true,
    failed: ({ reason }) => canReconnect(reason),
    "attention-required": ({ reason }) =>
      reason === "broadcaster-authorization-required",
  }),
  Match.orElse(() => false),
);

/** The actions a session allows, before accounting for requests in flight. */
const actionsFor = Session.match({
  Checking: () => ({ canConnect: false, canLeave: false }),
  Unavailable: () => ({ canConnect: false, canLeave: false }),
  Absent: () => ({ canConnect: true, canLeave: false }),
  Known: ({ status }) => ({
    canConnect: needsReconnect(status),
    canLeave: canLeaveChannel(status),
  }),
});

export const view = (h: Builder, model: ConnectionModel) => {
  const { canConnect, canLeave } = actionsFor(model.session);
  const isLeaving = model.activity === "leaving";

  return h.section.class(contentPage).children(
    h.a
      .attr("href", AppRoute.Home.href())
      .class("text-xs text-muted-foreground hover:text-foreground")
      .children("← Back to ARCToolsBot"),
    h.h1.class(pageTitle).children("Your channel connection."),
    h.p
      .class("text-sm leading-[1.8] text-muted-foreground")
      .children("One place to see if your chat is ready for the next raid."),
    Card(h, {
      className:
        "mt-[35px] gap-0 overflow-visible border border-border p-[25px] ring-0 tablet:p-[34px]",
    }).children(
      h.div
        .attrs({
          role: "status",
          "aria-live": "polite",
          "aria-atomic": "true",
        })
        .children(SessionStatus(h, model.session)),
      h.div.class("mt-[26px] flex flex-wrap gap-[14px]").children(
        canConnect && model.activity === "idle" && ConnectLink(h),
        canLeave &&
          Button(h, { variant: "secondary", size: "lg" })
            .disabled(isLeaving)
            .on("click", ConnectionMessage.ClickedLeaveChannel())
            .children(isLeaving ? "Leaving…" : "Leave channel"),
        Button(h, { variant: "secondary", size: "lg" })
          .disabled(model.activity !== "idle")
          .on("click", ConnectionMessage.ClickedCheckStatus())
          .children(
            model.activity === "checking" ? "Checking…" : "Check status",
          ),
      ),
      model.leaveFailed &&
        canLeave &&
        h.p
          .attr("role", "alert")
          .class("mt-4 text-sm")
          .children(
            "We could not confirm Leave. Try Leave channel again or check your status.",
          ),
      h.p
        .class("mt-[18px] text-[11px] leading-[1.7] text-muted-foreground")
        .children(
          "Status belongs to this browser session. Check again after completing Twitch authorization.",
        ),
    ),
  );
};
