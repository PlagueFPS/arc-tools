import { Match } from "effect";
import type { Html } from "effect/ui/html";
import { AlertDialog } from "effect/ui/kit";

import { Button } from "../components/ui/button";
import { Horizon, HorizonBands, type Signal } from "../view/horizon";
import { SkyHeading, TwitchLink, wrap } from "../view/shared";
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
    readonly title: string;
    readonly copy: string;
  },
) =>
  h.div(
    h.h2.class("sign-sm text-[clamp(26px,3vw,40px)]").children(options.title),
    h.p
      .class(
        "mx-auto mt-4 max-w-[56ch] text-[17px] leading-[1.6] text-pretty text-ground-muted tablet:text-lg",
      )
      .children(options.copy),
  );

const ChannelStatus = (h: Builder, status: EnrollmentStatus) =>
  Match.value(status).pipe(
    Match.discriminatorsExhaustive("kind")({
      pending: () =>
        Heading(h, {
          title: "Almost ready.",
          copy: "Your connection is still being verified. If Twitch authorization is open in another tab, finish there first. Then check your status again.",
        }),
      failed: ({ reason }) =>
        Heading(h, {
          title: "Let's get you connected.",
          copy: guidance(reason),
        }),
      left: ({ login }) =>
        Heading(h, {
          title: "Your channel has left.",
          copy: `ARCToolsBot has left ${login}'s Twitch chat. Connect again whenever you are ready.`,
        }),
      recovering: ({ login }) =>
        Heading(h, {
          title: "Reconnecting automatically.",
          copy: `ARCToolsBot is reconnecting to ${login}'s Twitch chat. New commands will resume when Twitch confirms access.`,
        }),
      "attention-required": ({ reason }) =>
        Heading(h, {
          title: "Action required.",
          copy: attentionMessage(reason),
        }),
      ready: ({ login }) =>
        h.div(
          Heading(h, {
            title: "You're raid ready.",
            copy: `ARCToolsBot is ready in ${login}'s Twitch chat.`,
          }),
          h.p
            .class("mt-5 text-[17px] text-ground-muted")
            .children(
              "Try it in your chat: ",
              h.code
                .class("font-sans font-semibold text-ground-foreground")
                .children("!find sensors"),
            ),
        ),
    }),
  );

const SessionStatus = (h: Builder, session: Session) =>
  Session.match(session, {
    Checking: () =>
      Heading(h, {
        title: "Getting your status…",
        copy: "Checking the connection session in this browser.",
      }),
    Absent: () =>
      Heading(h, {
        title: "Start with Twitch.",
        copy: "There is no connection session in this browser. Connect your channel, or return using the browser where you started.",
      }),
    Unavailable: () =>
      Heading(h, {
        title: "We couldn't check just now.",
        copy: "Your connection status could not be loaded. Check again in a moment. This does not mean your channel has disconnected.",
      }),
    Known: ({ status, stale }) =>
      h.div(
        ChannelStatus(h, status),
        stale &&
          h.p
            .class("mx-auto mt-5 max-w-[56ch] leading-[1.6]")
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

/** The light tells at a glance whether commands are getting through. */
const signalFor = (model: ConnectionModel): Signal =>
  model.activity === "idle"
    ? Session.guards.Known(model.session) &&
      model.session.status.kind === "ready"
      ? "on"
      : "off"
    : "checking";

const LeaveDialog = (h: Builder, model: ConnectionModel) => {
  const isLeaving = model.activity === "leaving";

  return AlertDialog(h, {
    key: "leave",
    props: { open: model.confirmingLeave },
    onEmit: {
      RequestedOpen: () =>
        ConnectionMessage.RequestedLeaveDialog({ open: true }),
      RequestedClose: () =>
        ConnectionMessage.RequestedLeaveDialog({ open: false }),
      Settled: () => undefined,
    },
    view: (dialog) =>
      h.div(
        Button(h, {
          element: dialog.trigger(h.button),
          variant: "groundSecondary",
          props: { disabled: isLeaving },
        }).children(isLeaving ? "Leaving…" : "Leave channel"),
        dialog.portal(h.div)?.children(
          dialog
            .backdrop(h.div)
            ?.class(
              "fixed inset-0 bg-[#0a0610]/70 transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:opacity-0",
            ),
          dialog
            .viewport(h.div)
            .class("fixed inset-0 grid place-items-center p-5")
            .children(
              dialog
                .popup(h.div)
                .class(
                  "w-full max-w-[440px] rounded-[28px] bg-background p-7 text-left text-foreground [--ring:var(--foreground)] transition-[opacity,scale] duration-200 ease-out data-ending-style:scale-[.98] data-ending-style:opacity-0 data-ending-style:duration-150 data-starting-style:scale-[.96] data-starting-style:opacity-0 tablet:p-8",
                )
                .children(
                  dialog
                    .title(h.h2)
                    .class("sign-sm text-[26px]")
                    .children("Leave your channel?"),
                  dialog
                    .description(h.p)
                    .class("mt-3 leading-[1.6] text-muted-foreground")
                    .children(
                      "ARCToolsBot stops answering in your Twitch chat. You can connect again at any time.",
                    ),
                  h.div.class("mt-7 flex flex-wrap gap-3").children(
                    Button(h, {
                      variant: "danger",
                      onPress: ConnectionMessage.ClickedLeaveChannel(),
                    }).children("Leave channel"),
                    Button(h, {
                      element: dialog.initialFocus(dialog.close(h.button)),
                      variant: "secondary",
                    }).children("Stay connected"),
                  ),
                ),
            ),
        ),
      ),
  });
};

export const view = (h: Builder, model: ConnectionModel) => {
  const { canConnect, canLeave } = actionsFor(model.session);
  const signal = signalFor(model);

  return h.div.class("flex grow flex-col").children(
    h.div
      .class(wrap, "pt-10 pb-12 text-center tablet:pt-16")
      .children(SkyHeading(h).children("Your channel connection")),
    Horizon(h, { signal })
      .class("grow")
      .children(
        HorizonBands(h),
        h.div
          .class(
            "horizon-face mx-auto w-[min(760px,calc(100%-40px))] pb-20 text-center",
          )
          .children(
            h.div
              .attrs({
                role: "status",
                "aria-live": "polite",
                "aria-atomic": "true",
              })
              .children(SessionStatus(h, model.session)),
            h.div.class("mt-9 flex flex-wrap justify-center gap-3").children(
              canConnect &&
                model.activity === "idle" &&
                TwitchLink(h, "groundPrimary").children("Connect Twitch"),
              canLeave && LeaveDialog(h, model),
              Button(h, {
                variant: "groundSecondary",
                props: { disabled: model.activity !== "idle" },
                onPress: ConnectionMessage.ClickedCheckStatus(),
              }).children(
                model.activity === "checking" ? "Checking…" : "Check status",
              ),
            ),
            model.leaveFailed &&
              canLeave &&
              h.p
                .attr("role", "alert")
                .class("mt-6")
                .children(
                  "We could not confirm Leave. Try Leave channel again or check your status.",
                ),
            h.p
              .class("mx-auto mt-9 max-w-[56ch] text-[15px] text-ground-muted")
              .children(
                "This page only knows about channels connected from this browser.",
              ),
          ),
      ),
  );
};
