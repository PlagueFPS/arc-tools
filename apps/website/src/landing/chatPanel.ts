import { Array as Arr, Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import { type Exchange, commandText } from "./chat";
import { Platform } from "./domain";
import type { LandingMessage, LandingModel } from "./message";
import { samples } from "./samples";

type Builder = Html.H<LandingMessage>;

/** Scrolls to each new message, as every chat does. */
const FollowChat = Mount.make(
  "FollowChat",
  { args: { last: Schema.Int, waiting: Schema.Boolean, platform: Platform } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.scrollTo({
          top: node.scrollHeight,
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        });
      }),
    ).pipe(Effect.as(Component.noop)),
);

/** Twitch puts the name in the line. Discord puts it above. */
const Name = (
  h: Builder,
  platform: Platform,
  name: string,
  className: string,
) =>
  h.span
    .class(
      "font-semibold",
      className,
      platform === "discord" ? "block text-[15px]" : "",
    )
    .children(name, platform === "twitch" && ": ");

const TypingDots = (h: Builder) =>
  h.span
    .key("typing")
    .attr("aria-hidden", "true")
    .class("inline-flex h-[1em] items-center gap-1")
    .children(
      Arr.map(["0", "1", "2"], (at) =>
        h.span
          .key(at)
          .class("typing-dot size-1.5 rounded-full bg-signal")
          .style({ "--at": at }),
      ),
    );

const ExchangeLines = (h: Builder, platform: Platform, exchange: Exchange) =>
  h.li
    .key(`${exchange.id}`)
    .class(
      "flex flex-col gap-1.5 break-words transition-[opacity,translate] duration-250 ease-out starting:translate-y-2 starting:opacity-0",
    )
    .children(
      h.p(
        Name(h, platform, exchange.author, ""),
        commandText(exchange.command, platform),
      ),
      h.p.children(
        Name(h, platform, "ARCToolsBot", "text-signal"),
        exchange.answered
          ? h.span
              .key("answer")
              .class(
                "transition-[opacity,filter] duration-250 ease-out starting:opacity-0 starting:blur-[2px]",
              )
              .children(samples[exchange.command].answer)
          : TypingDots(h),
      ),
    );

/** An example chat. Nothing in it is sent anywhere. */
export const ChatPanel = (h: Builder, model: LandingModel) =>
  h.ul
    .attrs({
      role: "log",
      "aria-label": "Example chat with the bot",
      // Playing on its own, it would talk over whatever is being read.
      "aria-live": model.playing ? "off" : "polite",
      tabindex: "0",
    })
    .onMount(
      FollowChat({
        last: model.nextId,
        waiting: Arr.some(model.exchanges, ({ answered }) => !answered),
        // Discord's layout is taller, so a switch moves the newest message.
        platform: model.platform,
      }),
    )
    .class(
      "chat-log flex h-[272px] w-full flex-col gap-5 overflow-y-auto overscroll-contain rounded-2xl px-5 pt-6 pb-4 text-left text-[17px] leading-[1.5] tablet:text-lg [&>:first-child]:mt-auto",
    )
    .children(
      Arr.map(model.exchanges, (exchange) =>
        ExchangeLines(h, model.platform, exchange),
      ),
    );
