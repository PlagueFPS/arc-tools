import { Array as Arr, Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Autocomplete } from "effect/ui/kit";

import { Icon } from "../view/icons";
import { type Exchange, Reply, completions, demoText } from "./chat";
import type { Platform } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

/** Keeps the newest message in view, as every chat does. */
const FollowChat = Mount.make(
  "FollowChat",
  { args: { last: Schema.Int, waiting: Schema.Boolean } },
  (node: HTMLElement, _args, changes) =>
    Stream.runForEach(changes, () =>
      Effect.sync(() => {
        node.scrollTop = node.scrollHeight;
      }),
    ).pipe(Effect.as(Component.noop)),
);

/** Twitch puts the name in the line. Discord puts it above. */
const Name = (h: Builder, platform: Platform, name: string) =>
  h.span
    .class(
      "font-semibold",
      name === "you" ? "" : "text-signal",
      platform === "discord" ? "block text-[15px]" : "",
    )
    .children(name, platform === "twitch" && ": ");

const TypingDots = (h: Builder) => [
  h.span.class("sr-only").children("ARCToolsBot is typing"),
  h.span
    .attr("aria-hidden", "true")
    .class("inline-flex h-[1em] items-center gap-1")
    .children(
      Arr.map(["0", "1", "2"], (at) =>
        h.span
          .key(at)
          .class("typing-dot size-1.5 rounded-full bg-signal")
          .style({ "--at": at }),
      ),
    ),
];

const ReplyLine = (h: Builder, platform: Platform, reply: Reply) => {
  const note = (text: string) =>
    h.p.key("note").class("text-[15px] text-ground-muted").children(text);

  return Reply.match(reply, {
    Asking: () =>
      h.p.key("bot").children(Name(h, platform, "ARCToolsBot"), TypingDots(h)),
    Answered: ({ text }) =>
      h.p
        .key("bot")
        .children(
          Name(h, platform, "ARCToolsBot"),
          h.span
            .key("answer")
            .class(
              "transition-[opacity,filter] duration-250 ease-out starting:opacity-0 starting:blur-[2px]",
            )
            .children(text),
        ),
    Note: ({ text }) => note(text),
    Unavailable: () =>
      note("The bot couldn’t be reached. Send the command again in a moment."),
  });
};

const ExchangeLines = (h: Builder, platform: Platform, exchange: Exchange) =>
  h.li
    .key(`${exchange.id}`)
    .class("flex flex-col gap-1.5 break-words")
    .children(
      h.p(Name(h, platform, "you"), exchange.text),
      ReplyLine(h, platform, exchange.reply),
    );

const Composer = (h: Builder, model: LandingModel) =>
  h.form.on("submit", LandingMessage.SubmittedDraft()).children(
    Autocomplete(h, {
      key: `composer-${model.platform}`,
      props: {
        open: model.completing,
        value: model.draft,
        items: Arr.map(completions(model), (text) => ({
          value: text,
          label: text,
        })),
        filter: "none",
        side: "top",
        sideOffset: 10,
        openOnInputClick: true,
      },
      onEmit: {
        RequestedOpen: () =>
          LandingMessage.RequestedCompletions({ open: true }),
        // A pick decides for itself whether there is more to choose.
        RequestedClose: ({ reason }) =>
          reason === "item-press"
            ? undefined
            : LandingMessage.RequestedCompletions({ open: false }),
        Updated: ({ value, reason }) =>
          reason === "item-press"
            ? LandingMessage.PickedCompletion({ text: value })
            : LandingMessage.TypedDraft({ draft: value }),
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: (autocomplete) =>
        h.div(
          autocomplete
            .inputGroup(h.div)
            .class(
              "flex items-center gap-2 rounded-full bg-ground-raised py-1.5 pr-1.5 pl-5 has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-ring",
            )
            .children(
              autocomplete
                .input(h.input)
                .attr("aria-label", "Message the bot")
                .attr("placeholder", `Try ${demoText("sell", model.platform)}`)
                .attr("autocapitalize", "off")
                .attr("enterkeyhint", "send")
                .attr("maxlength", "120")
                .class(
                  "h-11 min-w-0 grow bg-transparent text-[17px] outline-none placeholder:text-ground-muted",
                ),
              h.button
                .attr("type", "submit")
                .attr("aria-label", "Send")
                .class(
                  "grid size-11 shrink-0 place-items-center rounded-full bg-signal text-signal-ink transition-[scale] duration-150 ease-out active:scale-[.94]",
                )
                .children(Icon(h, "send", "size-5")),
            ),
          autocomplete.positioner(h.div).children(
            autocomplete
              .popup(h.div)
              .class(
                "max-h-[min(320px,var(--available-height))] w-(--anchor-width) origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-2xl bg-ground-foreground p-1.5 text-left text-signal-ink shadow-[0_18px_50px_-12px_rgb(0_0_0/.55)] transition-[opacity,scale] duration-150 ease-out data-empty:hidden data-ending-style:scale-[.98] data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:scale-[.97] data-starting-style:opacity-0",
              )
              .children(
                autocomplete
                  .list(h.div)
                  .attr("aria-label", "Ways to finish the command")
                  .children(
                    Arr.map(autocomplete.items, ({ value, label }) =>
                      autocomplete
                        .item({ element: h.div, value })
                        .class(
                          "flex min-h-11 cursor-pointer items-center rounded-[10px] px-3 font-medium data-highlighted:bg-signal-ink/12",
                        )
                        .children(label),
                    ),
                  ),
              ),
          ),
        ),
    }),
  );

/** A working chat with the bot. */
export const ChatPanel = (h: Builder, model: LandingModel) =>
  h.div.class("w-full text-left").children(
    h.ul
      .attrs({ role: "log", "aria-label": "Chat with the bot", tabindex: "0" })
      .onMount(
        FollowChat({
          last: model.nextId,
          waiting: Arr.some(model.exchanges, ({ reply }) =>
            Reply.guards.Asking(reply),
          ),
        }),
      )
      .class(
        "chat-log flex h-[216px] flex-col gap-5 overflow-y-auto overscroll-contain rounded-2xl px-5 pt-6 pb-4 text-[17px] leading-[1.5] tablet:text-lg [&>:first-child]:mt-auto",
      )
      .children(
        Arr.map(model.exchanges, (exchange) =>
          ExchangeLines(h, model.platform, exchange),
        ),
      ),
    Composer(h, model),
  );
