import { OwnerView } from "@arctools/twitch/owner";
import type { OwnerChannel } from "@arctools/twitch/owner";
import { Array as Arr, Order, Schema } from "effect";
import { UiSchema } from "effect/ui";

export { OwnerView };

export type OwnerReport = Extract<OwnerView, { kind: "owner" }>;

/**
 * What a request to the owner endpoints told us. `Absent` means nobody is
 * signed in. `Unavailable` says nothing about the bot, so it must never replace
 * a known view.
 */
export const Reply = UiSchema.TaggedEnum({
  Known: { view: OwnerView },
  Absent: {},
  Unavailable: {},
});

export type Reply = typeof Reply.Type;

/** What the page shows. `stale` marks a view the last refresh could not confirm. */
export const Session = UiSchema.TaggedEnum({
  Checking: {},
  Known: { view: OwnerView, stale: Schema.Boolean },
  Absent: {},
  Unavailable: {},
});

export type Session = typeof Session.Type;

const channelLabels: Readonly<Record<OwnerChannel["state"], string>> = {
  ready: "Ready",
  "waiting-for-bot": "Waiting for the bot",
  connecting: "Connecting",
  repairing: "Reconnecting",
  "authorization-required": "Needs the streamer to connect again",
};

export const channelLabel = (state: OwnerChannel["state"]) =>
  channelLabels[state];

/** Channels with a problem come first, so they are seen without scrolling. */
export const sortChannels = (channels: OwnerReport["channels"]) =>
  Arr.sort(
    channels,
    Order.combine(
      Order.mapInput(
        Order.Boolean,
        (channel: OwnerChannel) => channel.state === "ready",
      ),
      Order.mapInput(Order.String, (channel: OwnerChannel) => channel.login),
    ),
  );

export const summary = (report: OwnerReport) => {
  const bot = report.bot.login ?? "The bot account";

  if (report.bot.state === "authorization-required")
    return {
      title: "The bot needs access.",
      copy: `${bot} is no longer authorized on Twitch, so it can't chat anywhere. Repair the bot to get a link that restores it.`,
    };

  if (report.bot.state === "setup-required")
    return {
      title: "The bot isn't set up.",
      copy: "It has no working connection to Twitch yet. Repair the bot to finish setting it up.",
    };

  const waiting = Arr.filter(
    report.channels,
    (channel) => channel.state !== "ready",
  ).length;

  if (waiting > 0)
    return {
      title: "Some channels need a look.",
      copy: `${bot} is connected to Twitch, but ${waiting} of ${report.channels.length} channels can't use commands right now.`,
    };

  return {
    title: "Everything is ready.",
    copy:
      report.channels.length === 0
        ? `${bot} is connected to Twitch. No channel has added it yet.`
        : `${bot} is connected to Twitch and answering in every channel.`,
  };
};
