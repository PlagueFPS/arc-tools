import { Array as Arr, type Record } from "effect";
import type { Html } from "effect/ui/html";

import { type Author, type ChatLine, samples } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

const authorColor = {
  scrappy: "text-[#74dfbb]",
  luna_loots: "text-[#65b9ff]",
  moss: "text-[#c49bff]",
  raider_elle: "text-[#ffb17e]",
  You: "text-[#ffb17e]",
  ARCToolsBot: "text-[#f1c34b]",
} satisfies Record.ReadonlyRecord<typeof Author.Type, string>;

const Line = (h: Builder, line: ChatLine) =>
  h.p
    .key(`${line.id}`)
    .class("mb-2.5 text-sm leading-[1.65] break-words last:mb-0")
    .children(
      (line.author === "moss" || line.author === "ARCToolsBot") &&
        h.span
          .attr("aria-label", "Moderator")
          .class(
            "mr-1 inline-grid size-3.5 place-items-center rounded-[2px] bg-[#00875a] align-[1px] text-[11px] text-white",
          )
          .children("◆"),
      h.strong.class(authorColor[line.author]).children(line.author),
      h.span(`: ${line.text}`),
    );

const ChatHeader = (h: Builder) =>
  h.div
    .class(
      "flex items-center justify-between border-b border-[#35353a] px-[18px] py-[17px] text-sm",
    )
    .children(
      h.span.attr("aria-hidden", "true").children("←"),
      h.strong.class("font-semibold").children("Stream chat"),
      h.svg
        .attr("viewBox", "0 0 20 20")
        .attr("aria-hidden", "true")
        .class("size-[18px] fill-none stroke-[#d4d4d8] stroke-[1.5]")
        .children(
          h.circle.attrs({ cx: "8", cy: "6", r: "3" }),
          h.path.attr(
            "d",
            "M2 17v-2a6 6 0 0 1 12 0v2M14 4a3 3 0 0 1 0 6m2 7v-2",
          ),
        ),
    );

const Composer = (h: Builder, input: string) =>
  h.form
    .on("submit", LandingMessage.SubmittedChat())
    .class("px-3 pb-3")
    .children(
      h.div
        .class(
          "flex items-center gap-2.5 rounded-[5px] border border-[#6a6a73] bg-[#252529] px-3 focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-[#bf94ff]",
        )
        .children(
          h.input
            .id("chat-message")
            .value(input)
            .on("input", ({ value }) =>
              LandingMessage.UpdatedChatInput({ value }),
            )
            .on("focus", LandingMessage.FocusedChatInput())
            .on("blur", LandingMessage.BlurredChatInput())
            .attrs({
              name: "message",
              placeholder: "Send a message",
              "aria-label": "Try a chat command",
              autocomplete: "off",
              maxlength: "160",
            })
            .class(
              "min-w-0 flex-1 border-0 bg-transparent py-[13px] text-[13px] text-[#efeff1] outline-none placeholder:text-[#adadb8]",
            ),
          h.span
            .attr("aria-hidden", "true")
            .class("text-[22px] text-[#adadb8]")
            .children("☺"),
        ),
      h.div
        .class("flex items-center justify-between gap-3 pt-2.5")
        .children(
          h.span.class("text-xs text-[#adadb8]").children("Sample chat"),
          h.button
            .attr("type", "submit")
            .class(
              "rounded bg-twitch px-[13px] py-2 text-[13px] font-semibold text-white hover:bg-twitch-hover",
            )
            .children("Chat"),
        ),
    );

export const Chat = (h: Builder, model: LandingModel) =>
  h.section
    .id("chat-preview")
    .attr("aria-label", "Interactive Twitch chat preview")
    .class(
      "overflow-hidden rounded-lg border border-[#39393e] bg-[#18181b] font-[Arial,sans-serif] text-[#efeff1] shadow-[10px_12px_0_var(--plate)] max-[620px]:shadow-[6px_8px_0_var(--plate)]",
    )
    .children(
      ChatHeader(h),
      h.div
        .id("chat-feed")
        .attrs({
          role: "log",
          "aria-live": "off",
          "aria-label": "Sample stream conversation",
          tabindex: "0",
        })
        .class(
          "h-[280px] overflow-y-auto overscroll-contain px-4 pt-7 pb-6 [scrollbar-color:#55555f_#18181b] [scrollbar-width:thin] focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-[#bf94ff]",
        )
        .children(Arr.map(model.lines, (line) => Line(h, line))),
      Composer(h, model.input),
      h.div
        .class(
          "flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-[#35353a] px-3.5 py-2 text-[13px] text-[#adadb8]",
        )
        .children(
          h.span("Try"),
          Arr.map(samples, (sample) =>
            h.button
              .attr("type", "button")
              .on(
                "click",
                LandingMessage.ClickedTryCommand({ text: sample.command }),
              )
              .class(
                "min-h-11 bg-transparent py-2 text-[13px] text-[#d2b4ff] underline underline-offset-3 hover:text-white active:bg-white/10",
              )
              .children(sample.command),
          ),
        ),
    );
