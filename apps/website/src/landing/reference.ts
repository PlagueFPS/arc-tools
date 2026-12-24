import type { CommandName } from "@arctools/commands/catalog";
import { Array as Arr } from "effect";
import type { Html } from "effect/ui/html";

import { buttonVariants } from "../components/ui/button";
import { nativeNavigation, wrap } from "../view/shared";
import { CopyButton, PlatformPicker } from "./controls";
import { catalogEntry, groups } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

const CommandRow = (h: Builder, model: LandingModel, name: CommandName) => {
  const command = catalogEntry(name);
  const example = command.example[model.platform];

  return h.li
    .key(name)
    .class(
      "grid items-center gap-x-8 gap-y-3 py-6 not-first:border-t not-first:border-ground-border tablet:grid-cols-[1fr_auto] first:pt-0 last:pb-0",
    )
    .children(
      h.div(
        h.h4
          .class("sign-sm text-[22px] break-words")
          .children(command.usage[model.platform]),
        h.p
          .class("mt-1.5 max-w-[52ch] leading-[1.55] text-ground-muted")
          .children(command.description),
      ),
      h.div.class("flex items-center gap-3").children(
        h.a
          .attr("href", "#try")
          .attr("rel", nativeNavigation)
          .attr("aria-label", `Try ${name} in the example chat`)
          .on("click", LandingMessage.SelectedCommand({ command: name }))
          .class(buttonVariants({ variant: "groundSecondary" }))
          .children("Try it"),
        CopyButton(h, {
          text: example,
          copied: model.copied,
          label: `Copy ${example}`,
        }),
      ),
    );
};

export const CommandReference = (h: Builder, model: LandingModel) =>
  h.section
    .id("commands")
    .attr("tabindex", "-1")
    .attr("aria-labelledby", "commands-title")
    .class(
      "on-ground bg-ground text-ground-foreground outline-none scroll-mt-0",
    )
    .children(
      h.div.class(wrap, "pt-16 pb-24 tablet:pt-24 tablet:pb-32").children(
        h.div
          .class(
            "mb-14 flex flex-wrap items-end justify-between gap-6 tablet:mb-20",
          )
          .children(
            h.h2
              .id("commands-title")
              .class("sign text-[clamp(32px,4vw,56px)]")
              .children("Ten commands, one per question"),
            PlatformPicker(h, model.platform, "reference"),
          ),
        h.div.class("flex flex-col gap-16 tablet:gap-20").children(
          Arr.map(groups, (group, index) =>
            h.section
              .key(group.title)
              .attr("aria-labelledby", `group-${index}`)
              .class("grid gap-x-10 gap-y-6 desktop:grid-cols-[230px_1fr]")
              .children(
                h.h3
                  .id(`group-${index}`)
                  .class(
                    "sign-sm self-start text-[22px] desktop:sticky desktop:top-8",
                  )
                  .children(group.title),
                h.ul.children(
                  Arr.map(group.commands, (name) => CommandRow(h, model, name)),
                ),
              ),
          ),
        ),
      ),
    );
