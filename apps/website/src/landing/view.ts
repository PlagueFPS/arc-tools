import type { Html } from "effect/ui/html";

import { DiscordLink, SkyHeading, TwitchLink, wrap } from "../view/shared";
import { Dial } from "./dial";
import type { LandingMessage, LandingModel } from "./message";
import { CommandReference } from "./reference";
import { Questions, Setup } from "./setup";

type Builder = Html.H<LandingMessage>;

const Hero = (h: Builder) =>
  h.section
    .class(wrap, "pt-8 pb-10 text-center tablet:pt-10 tablet:pb-12")
    .children(
      SkyHeading(h).children("Ask chat where the loot is."),
      h.p
        .class(
          "mx-auto mt-5 max-w-[62ch] text-[17px] leading-[1.55] text-balance text-muted-foreground tablet:text-xl tablet:leading-[1.5]",
        )
        .children(
          "ARCToolsBot answers ARC Raiders questions in your Twitch chat and Discord server: drops, trader prices, crafting, recycling and live events. Turn the dial or type a command to try it.",
        ),
      h.div
        .class(
          "mt-7 flex flex-wrap justify-center gap-3 max-[430px]:mx-auto max-[430px]:grid max-[430px]:w-fit",
        )
        .children(
          TwitchLink(h, "primary").children("Add to Twitch"),
          DiscordLink(h, "secondary").children("Add to Discord"),
        ),
    );

export const view = (h: Builder, model: LandingModel) =>
  h.div(
    Hero(h),
    Dial(h, model),
    CommandReference(h, model),
    Setup(h, model),
    Questions(h, model),
    h.p
      .attrs({ role: "status", "aria-live": "polite" })
      .class("sr-only")
      .children(model.announcement),
  );
