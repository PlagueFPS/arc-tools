import { Array as Arr } from "effect";
import type { Html } from "effect/ui/html";

import { Button, buttonVariants } from "../components/ui/button";
import { ownerSignInPath } from "../routes";
import { Horizon, HorizonBands, type Signal } from "../view/horizon";
import { PlatformIcon } from "../view/icons";
import { SkyHeading, nativeNavigation, wrap } from "../view/shared";
import {
  type OwnerReport,
  type OwnerView,
  Session,
  channelLabel,
  sortChannels,
  summary,
} from "./domain";
import { OwnerMessage, type OwnerModel } from "./message";

type Builder = Html.H<OwnerMessage>;

const Heading = (
  h: Builder,
  options: { readonly title: string; readonly copy: string },
) =>
  h.div(
    h.h2.class("sign-sm text-[clamp(26px,3vw,40px)]").children(options.title),
    h.p
      .class(
        "mx-auto mt-4 max-w-[56ch] text-[17px] leading-[1.6] text-pretty text-ground-muted tablet:text-lg",
      )
      .children(options.copy),
  );

const ViewStatus = (h: Builder, view: OwnerView) =>
  view.kind === "owner"
    ? Heading(h, summary(view))
    : Heading(h, {
        title: "This page is for the bot's owner.",
        copy: `You're signed in to Twitch as ${view.login} (user ID ${view.id}), which isn't the owner's account. Sign in again to use another account.`,
      });

const SessionStatus = (h: Builder, session: Session) =>
  Session.match(session, {
    Checking: () =>
      Heading(h, {
        title: "Checking the bot…",
        copy: "Looking up the bot and its channels.",
      }),
    Absent: () =>
      Heading(h, {
        title: "Sign in to continue.",
        copy: "This page is for the bot's owner. Sign in with the Twitch account that manages it.",
      }),
    Unavailable: () =>
      Heading(h, {
        title: "We couldn't check just now.",
        copy: "The bot didn't answer. Check again in a moment.",
      }),
    Known: ({ view, stale }) =>
      h.div(
        ViewStatus(h, view),
        stale &&
          h.p
            .class("mx-auto mt-5 max-w-[56ch] leading-[1.6]")
            .children(
              "The bot didn't answer. This is what it last reported. Check again in a moment.",
            ),
      ),
  });

const Authorizations = (h: Builder, report: OwnerReport) =>
  report.authorizations.length > 0 &&
  h.section.class("mt-10").children(
    h.h3.class("text-lg font-semibold").children("Approve access on Twitch"),
    h.p
      .class(
        "mx-auto mt-2 max-w-[56ch] leading-[1.6] text-pretty text-ground-muted",
      )
      .children(
        "Open each link signed in to Twitch as that account, then repair the bot again.",
      ),
    h.ul.class("mt-5 flex flex-wrap justify-center gap-3").children(
      Arr.map(report.authorizations, (authorization) =>
        h.li.children(
          h.a
            .attrs({
              href: authorization.url,
              target: "_blank",
              rel: "noopener noreferrer",
            })
            .class(buttonVariants({ variant: "groundPrimary" }))
            .children(
              `Approve ${authorization.login}`,
              h.span.class("sr-only").children(" (opens in a new tab)"),
            ),
        ),
      ),
    ),
  );

const Channels = (h: Builder, report: OwnerReport) =>
  report.channels.length > 0 &&
  h.section
    .class("mt-12 text-left")
    .children(
      h.h3
        .class("text-lg font-semibold")
        .children(`Channels (${report.channels.length})`),
      h.ul
        .class("mt-3 border-t border-ground-border")
        .children(
          Arr.map(sortChannels(report.channels), (channel) =>
            h.li
              .class(
                "flex flex-wrap justify-between gap-x-6 gap-y-1 border-b border-ground-border py-3",
              )
              .children(
                h.span.class("font-semibold break-all").children(channel.login),
                h.span
                  .class(
                    channel.state === "ready"
                      ? "text-ground-muted"
                      : "text-ground-foreground",
                  )
                  .children(channelLabel(channel.state)),
              ),
          ),
        ),
    );

const outcomes: Readonly<Record<OwnerModel["outcome"], string | null>> = {
  none: null,
  repaired: "Repair finished. Reconnecting a channel can take a few minutes.",
  "repair-failed":
    "The repair didn't finish. Another one may be running, so wait a moment and try again.",
  "sign-out-failed": "We couldn't sign you out. Try again.",
};

const Outcome = (h: Builder, model: OwnerModel, report: OwnerReport | null) => {
  const text =
    model.outcome === "repaired" && report && report.authorizations.length > 0
      ? null
      : outcomes[model.outcome];

  return (
    text &&
    h.p
      .attr("role", model.outcome === "repaired" ? "status" : "alert")
      .class("mt-6")
      .children(text)
  );
};

/** The light tells at a glance whether the bot can chat. */
const signalFor = (model: OwnerModel, report: OwnerReport | null): Signal =>
  model.activity === "idle"
    ? report?.bot.state === "ready"
      ? "on"
      : "off"
    : "checking";

const SignInLink = (h: Builder, label: string) =>
  h.a
    .attr("href", ownerSignInPath)
    .attr("rel", nativeNavigation)
    .class(buttonVariants({ variant: "groundPrimary" }))
    .children(PlatformIcon(h, "twitch"), label);

export const view = (h: Builder, model: OwnerModel) => {
  const known = Session.guards.Known(model.session) ? model.session.view : null;
  const report = known?.kind === "owner" ? known : null;
  const isIdle = model.activity === "idle";
  const isAbsent = Session.guards.Absent(model.session);

  return h.div.class("flex grow flex-col").children(
    h.div
      .class(wrap, "pt-10 pb-12 text-center tablet:pt-16")
      .children(SkyHeading(h).children("Bot status")),
    Horizon(h, { signal: signalFor(model, report) })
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
              isAbsent && SignInLink(h, "Sign in with Twitch"),
              known?.kind === "not-owner" &&
                SignInLink(h, "Use another account"),
              report &&
                Button(h, {
                  variant: "groundPrimary",
                  props: { disabled: !isIdle },
                  onPress: OwnerMessage.ClickedRepair(),
                }).children(
                  model.activity === "repairing" ? "Repairing…" : "Repair bot",
                ),
              !isAbsent &&
                known?.kind !== "not-owner" &&
                Button(h, {
                  variant: "groundSecondary",
                  props: { disabled: !isIdle },
                  onPress: OwnerMessage.ClickedRefresh(),
                }).children(
                  model.activity === "checking" ? "Checking…" : "Check again",
                ),
              known &&
                Button(h, {
                  variant: "groundSecondary",
                  props: { disabled: !isIdle },
                  onPress: OwnerMessage.ClickedSignOut(),
                }).children(
                  model.activity === "signing-out"
                    ? "Signing out…"
                    : "Sign out",
                ),
            ),
            Outcome(h, model, report),
            report && Authorizations(h, report),
            report && Channels(h, report),
          ),
      ),
  );
};
