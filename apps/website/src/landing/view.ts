import { Array as Arr, Match, Option } from "effect";
import { Html } from "effect/ui/html";

import { enrollmentPath } from "../routes";
import { PlatformIcon } from "../view/icons";
import { nativeNavigation } from "../view/shared";
import { Chat } from "./chat";
import { Category, categoryLayout, visibleCommands } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

export const categoryRefs = {
  All: Html.ref("CategoryAll", "button"),
  Items: Html.ref("CategoryItems", "button"),
  Workshop: Html.ref("CategoryWorkshop", "button"),
  Events: Html.ref("CategoryEvents", "button"),
};

/** The category a key moves to from `category`, or none for other keys. */
const categoryForKey = (category: Category, key: string) => {
  const last = Category.literals.length - 1;
  const index = Category.literals.indexOf(category);

  return Match.value(key).pipe(
    Match.whenOr("Enter", " ", () => index),
    Match.when("ArrowRight", () => (index === last ? 0 : index + 1)),
    Match.when("ArrowLeft", () => (index === 0 ? last : index - 1)),
    Match.when("Home", () => 0),
    Match.when("End", () => last),
    Match.whenOr("1", "2", "3", "4", (digit) => Number(digit) - 1),
    Match.option,
    Option.flatMap((next) => Arr.get(Category.literals, next)),
  );
};

const CategoryPicker = (h: Builder, model: LandingModel) => {
  const selected = categoryLayout[model.category];

  return h.div
    .attrs({ role: "group", "aria-label": "Command category" })
    .class(
      "relative inline-flex items-center gap-0.5 rounded-full bg-[rgba(10,10,10,.82)] p-1 font-sans text-[13px] leading-none shadow-[0_0_0_1px_rgba(255,255,255,.08)_inset,0_2px_6px_rgba(0,0,0,.15)] backdrop-blur-[12px] backdrop-saturate-[1.4] dark:bg-muted",
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          "absolute top-1 left-0 h-7 rounded-full bg-white/12",
          model.animateCategory
            ? "transition-[transform,width] duration-250 ease-[cubic-bezier(.23,1,.32,1)] motion-reduce:transition-none"
            : "transition-none",
        )
        .style({
          width: `${selected.width}px`,
          transform: `translateX(${selected.left}px)`,
        }),
      Arr.map(Category.literals, (category) =>
        h.button
          .ref(categoryRefs[category])
          .id(`category-${category}`)
          .attr("type", "button")
          .attr("aria-pressed", `${model.category === category}`)
          .on("click", LandingMessage.ClickedCategory({ category }))
          .on(
            "keydown",
            ({ key, ctrl, meta, alt }) =>
              ctrl || meta || alt
                ? undefined
                : categoryForKey(category, key).pipe(
                    Option.map((next) =>
                      LandingMessage.PressedCategoryKey({ category: next }),
                    ),
                    Option.getOrUndefined,
                  ),
            { preventDefault: true },
          )
          .style({ width: `${categoryLayout[category].width}px` })
          .class(
            "relative flex h-7 items-center justify-center rounded-full bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40",
            model.category === category
              ? "text-white"
              : "text-white/55 hover:text-white/85",
          )
          .children(category),
      ),
    );
};

type CatalogCommand = ReturnType<typeof visibleCommands>[number];

const CommandExample = (
  h: Builder,
  options: {
    readonly command: CatalogCommand;
    readonly platform: "twitch" | "discord";
    readonly copied: LandingModel["copied"];
  },
) => {
  const example = options.command.example[options.platform];

  return h.div.class("min-w-0").children(
    h.span
      .class("mb-[7px] block text-xs text-muted-foreground")
      .children(options.platform === "twitch" ? "Twitch" : "Discord"),
    h.button
      .attr("type", "button")
      .attr(
        "aria-label",
        `Copy ${options.platform} example for ${options.command.name}`,
      )
      .on("click", LandingMessage.ClickedCopyCommand({ text: example }))
      .class(
        "flex min-h-[47px] w-full items-center justify-between gap-3 rounded border border-border bg-transparent px-3.5 py-3 text-left active:bg-muted text-[15px]",
      )
      .children(
        h.code.class("font-sans font-semibold break-words").children(example),
        h.span
          .attr("aria-hidden", "true")
          .class("text-xs text-muted-foreground")
          .children(
            Option.contains(options.copied, example) ? "Copied" : "Copy",
          ),
      ),
  );
};

const CommandReference = (h: Builder, model: LandingModel) => {
  const visible = visibleCommands(model.category);

  return h.section
    .id("commands")
    .attr("tabindex", "-1")
    .class("border-t border-border pt-[54px] max-[620px]:pt-[35px]")
    .children(
      h.div
        .class(
          "mb-7 flex items-end justify-between gap-[30px] max-[620px]:flex-col max-[620px]:items-start max-[620px]:gap-3.5",
        )
        .children(
          h.h2
            .class(
              "text-[clamp(32px,4vw,49px)] leading-[1.08] font-semibold tracking-[-.035em]",
            )
            .children("Commands"),
          h.p
            .class(
              "max-w-[350px] text-base leading-[1.6] text-muted-foreground",
            )
            .children(
              "All 10 commands, ready for either chat. Pick an example to copy it.",
            ),
        ),
      h.div
        .class("mb-7 flex flex-wrap items-center gap-2.5")
        .children(CategoryPicker(h, model)),
      h.p
        .attr("role", "status")
        .class("mb-3.5 text-[13px] text-muted-foreground")
        .children(`${visible.length} commands`),
      Arr.map(visible, (command) =>
        h.article
          .key(command.name)
          .class(
            "grid grid-cols-[minmax(150px,1.1fr)_minmax(0,2fr)] gap-[30px] border-t border-border py-6 max-[900px]:grid-cols-1 max-[900px]:gap-[15px]",
          )
          .children(
            h.div(
              h.h3
                .class("mb-[5px] text-[23px] font-semibold tracking-[-.02em]")
                .children(command.name),
              h.p
                .class(
                  "max-w-[360px] text-[15px] leading-[1.6] text-muted-foreground",
                )
                .children(command.description),
            ),
            h.div
              .class("grid grid-cols-2 gap-3 max-[620px]:grid-cols-1")
              .children(
                CommandExample(h, {
                  command,
                  platform: "twitch",
                  copied: model.copied,
                }),
                CommandExample(h, {
                  command,
                  platform: "discord",
                  copied: model.copied,
                }),
              ),
          ),
      ),
    );
};

const InstallLink = (h: Builder, platform: "twitch" | "discord") =>
  h.a
    .class(
      "motion-safe:[&:not(:focus-visible)]:transition-transform motion-safe:[&:not(:focus-visible)]:duration-[140ms] motion-safe:[&:not(:focus-visible)]:ease-[cubic-bezier(.23,1,.32,1)] motion-safe:[&:active:not(:focus-visible)]:scale-[.98] inline-flex min-h-[50px] items-center justify-center gap-2.5 rounded-[5px] border px-[21px] text-base font-semibold text-white max-[900px]:px-[15px] max-[900px]:text-[15px]",
      platform === "twitch"
        ? "border-twitch bg-twitch hover:border-twitch-hover hover:bg-twitch-hover"
        : "border-discord bg-discord hover:border-discord-hover hover:bg-discord-hover",
    )
    .children(PlatformIcon(h, platform));

export const view = (h: Builder, model: LandingModel) =>
  h.div
    .class(
      "mx-auto w-[min(1180px,calc(100%-80px))] pb-[48px] max-[900px]:w-[calc(100%-40px)]",
    )
    .children(
      h.section
        .class(
          "grid grid-cols-[1.1fr_1fr] items-center gap-[70px] pt-[66px] pb-16 max-[900px]:grid-cols-1 max-[900px]:gap-9 max-[620px]:py-10",
        )
        .children(
          h.div(
            h.h1
              .class(
                "max-w-[680px] text-[clamp(50px,6.2vw,84px)] leading-[1.02] font-semibold tracking-[-.055em] max-[620px]:text-[clamp(46px,10vw,62px)]",
              )
              .children(
                "The best ",
                h.span.class("whitespace-nowrap").children("ARC Raiders"),
                " ",
                h.span.class("whitespace-nowrap").children("chat bot."),
              ),
            h.p
              .class(
                "mt-[26px] mb-[27px] max-w-[430px] text-[19px] leading-[1.6] max-[900px]:text-[17px]",
              )
              .children(
                "Give your Twitch chat and Discord server instant answers on ARC drops, trader prices, crafting benches, recycle yields, and live Topside events.",
              ),
            h.div.class("flex flex-wrap gap-3 max-[900px]:gap-2").children(
              InstallLink(h, "twitch")
                .attr("href", enrollmentPath)
                .attr("rel", nativeNavigation)
                .children("Add to Twitch"),
              InstallLink(h, "discord")
                .attr("href", import.meta.env.VITE_DISCORD_INSTALL_URL)
                .children("Add to Discord"),
            ),
            h.p
              .class(
                "mt-[15px] text-[13px] leading-[1.6] text-muted-foreground",
              )
              .children("For your Twitch channel or Discord server."),
          ),
          Chat(h, model),
        ),
      CommandReference(h, model),
      h.p
        .attrs({ role: "status", "aria-live": "polite" })
        .class("sr-only")
        .children(model.announcement),
    );
