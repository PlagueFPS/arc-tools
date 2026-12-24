import { Array as Arr } from "effect";
import type { Html } from "effect/ui/html";
import { Accordion, AccordionItem, makeTabs } from "effect/ui/kit";

import { PlatformIcon, Icon } from "../view/icons";
import { DiscordLink, TwitchLink, wrap } from "../view/shared";
import { Platform, platformName } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

const PlatformTabs = makeTabs({ value: Platform });

const steps = {
  twitch: [
    {
      title: "Approve the bot",
      copy: "Sign in with your broadcaster account. Twitch asks you to let ARCToolsBot join your channel’s chat.",
    },
    {
      title: "See it connect",
      copy: "You land on the connection page, which says when the bot is ready in your chat.",
    },
    {
      title: "Type !find sensors",
      copy: "The bot answers in chat. Every command starts with an exclamation mark.",
    },
  ],
  discord: [
    {
      title: "Pick a server",
      copy: "Choose any server you manage. The bot only adds its slash commands, and asks for no server permissions.",
    },
    {
      title: "Type / in any channel",
      copy: "Choose a command, and Discord suggests items, arcs and events as you type.",
    },
  ],
} satisfies Record<
  Platform,
  ReadonlyArray<{ readonly title: string; readonly copy: string }>
>;

export const Setup = (h: Builder, model: LandingModel) =>
  h.section
    .attr("aria-labelledby", "setup-title")
    .class(wrap, "py-20 tablet:py-28")
    .children(
      PlatformTabs(h, {
        key: "setup",
        props: {
          value: model.platform,
          tabs: Arr.map(Platform.literals, (value) => ({ value })),
          activateOnFocus: true,
        },
        onEmit: {
          Selected: ({ value }) =>
            LandingMessage.SelectedPlatform({ platform: value }),
        },
        view: (tabs) =>
          tabs
            .root(h.div)
            .class("grid gap-x-16 gap-y-10 desktop:grid-cols-[1fr_1.2fr]")
            .children(
              h.div(
                h.h2
                  .id("setup-title")
                  .class("sign text-[clamp(32px,4vw,56px)]")
                  .children("Set up in a minute"),
                tabs
                  .list(h.div)
                  .attr("aria-label", "Where to add the bot")
                  .class(
                    "relative mt-8 inline-grid grid-cols-2 rounded-full bg-muted p-1",
                  )
                  .children(
                    h.span
                      .attr("aria-hidden", "true")
                      .class(
                        "absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-foreground transition-[translate] duration-250 ease-out",
                        model.platform === "discord"
                          ? "translate-x-full"
                          : "translate-x-0",
                      ),
                    Arr.map(Platform.literals, (value) =>
                      tabs
                        .tab({
                          element: h.button.attr("type", "button"),
                          value,
                        })
                        .class(
                          "relative flex min-h-11 items-center justify-center gap-2 rounded-full px-5 font-semibold text-muted-foreground transition-[color,scale] duration-200 ease-out active:scale-[.97] data-active:text-background",
                        )
                        .children(PlatformIcon(h, value), platformName[value]),
                    ),
                  ),
              ),
              // Both panels share one cell and stay drawn, so the page keeps
              // its height whichever is showing.
              h.div.class("grid").children(
                Arr.map(Platform.literals, (value) =>
                  tabs
                    .panel({ element: h.div, value })
                    ?.class(
                      "rounded-2xl transition-[opacity,translate] duration-250 ease-out [grid-area:1/1] data-ending-style:opacity-0 data-ending-style:duration-100 data-starting-style:translate-y-2 data-starting-style:opacity-0",
                    )
                    .children(
                      h.ol.class("flex flex-col gap-8").children(
                        Arr.map(steps[value], (step, index) =>
                          h.li
                            .key(step.title)
                            .class("grid grid-cols-[48px_1fr] gap-x-4")
                            .children(
                              h.span
                                .attr("aria-hidden", "true")
                                .class("sign text-[40px] leading-[.9]")
                                .children(`${index + 1}`),
                              h.div(
                                h.h3
                                  .class("sign-sm text-[22px]")
                                  .children(step.title),
                                h.p
                                  .class(
                                    "mt-2 max-w-[52ch] text-[17px] leading-[1.6] text-muted-foreground",
                                  )
                                  .children(step.copy),
                              ),
                            ),
                        ),
                      ),
                      h.div
                        .class("mt-10 tablet:pl-16")
                        .children(
                          value === "twitch"
                            ? TwitchLink(h, "primary").children("Add to Twitch")
                            : DiscordLink(h, "primary").children(
                                "Add to Discord",
                              ),
                        ),
                    ),
                ),
              ),
            ),
      }),
    );

const questions = [
  {
    id: "source",
    question: "Where do the answers come from?",
    answer:
      "From the Metaforge ARC Raiders API. Event times are refreshed every minute, and item, arc and trader data every day.",
  },
  {
    id: "access",
    question: "What access does the bot get?",
    answer:
      "On Twitch, permission to join your channel’s chat as a bot. On Discord, its own slash commands and no server permissions.",
  },
  {
    id: "remove",
    question: "How do I remove it?",
    answer:
      "On Twitch, open Connection status in the browser you connected with and choose Leave channel. On Discord, remove ARCToolsBot from your server like any other app.",
  },
  {
    id: "official",
    question: "Is this made by Embark Studios?",
    answer:
      "No. ARCToolsBot is a community project and isn’t affiliated with Embark Studios.",
  },
];

export const Questions = (h: Builder, model: LandingModel) =>
  h.section
    .attr("aria-labelledby", "questions-title")
    .class(
      wrap,
      "grid gap-x-16 gap-y-8 border-t border-border py-20 tablet:py-28 desktop:grid-cols-[1fr_1.2fr]",
    )
    .children(
      h.h2
        .id("questions-title")
        .class("sign text-[clamp(32px,4vw,56px)]")
        .children("Before you add it"),
      Accordion(h, {
        props: { value: model.openQuestions, hiddenUntilFound: true },
        onEmit: {
          Toggled: ({ value }) =>
            LandingMessage.ToggledQuestions({ open: value }),
        },
        view: (accordion) =>
          accordion.root(h.div).children(
            Arr.map(questions, ({ id, question, answer }, index) =>
              AccordionItem(h, {
                key: id,
                props: { value: id, index },
                view: (item) =>
                  item
                    .root(h.div)
                    .class("not-first:border-t not-first:border-border")
                    .children(
                      item.header(h.h3).children(
                        item
                          .trigger(h.button)
                          .class(
                            "group sign-sm flex min-h-16 w-full items-center justify-between gap-6 rounded-lg py-4 text-left text-xl",
                          )
                          .children(
                            question,
                            h.span
                              .class(
                                "transition-[rotate] duration-250 ease-out group-data-panel-open:rotate-45",
                              )
                              .children(Icon(h, "plus", "size-6")),
                          ),
                      ),
                      item
                        .panel(h.div)
                        ?.class(
                          "h-(--accordion-panel-height) overflow-hidden transition-[height,opacity] duration-250 ease-out data-ending-style:h-0 data-ending-style:opacity-0 data-ending-style:duration-200 data-starting-style:h-0 data-starting-style:opacity-0",
                        )
                        .children(
                          h.p
                            .class(
                              "max-w-[60ch] pb-6 text-[17px] leading-[1.6] text-muted-foreground",
                            )
                            .children(answer),
                        ),
                    ),
              }),
            ),
          ),
      }),
    );
