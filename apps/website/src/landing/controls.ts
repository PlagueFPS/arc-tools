import { Array as Arr, Option } from "effect";
import type { Html } from "effect/ui/html";
import { makeToggleGroup } from "effect/ui/kit";

import { Button } from "../components/ui/button";
import { Icon, PlatformIcon } from "../view/icons";
import { Platform, platformName } from "./domain";
import { LandingMessage, type LandingModel } from "./message";

type Builder = Html.H<LandingMessage>;

const PlatformToggle = makeToggleGroup({ value: Platform });

const face =
  "flex items-center gap-2 transition-[opacity,filter] duration-200 ease-out [grid-area:1/1]";

const hidden = "opacity-0 blur-[2px]";

/** Both labels share one cell, so the button keeps its width when they swap. */
export const CopyButton = (
  h: Builder,
  options: {
    readonly text: string;
    readonly copied: LandingModel["copied"];
    readonly label: string;
  },
) => {
  const copied = Option.contains(options.copied, options.text);

  return Button(h, {
    variant: "groundSecondary",
    element: h.button.attr("aria-label", options.label),
    onPress: LandingMessage.ClickedCopyCommand({ text: options.text }),
  }).children(
    h.span
      .attr("aria-hidden", "true")
      .class("grid place-items-center")
      .children(
        h.span
          .class(face, copied ? hidden : "")
          .children(Icon(h, "copy"), "Copy"),
        h.span
          .class(face, copied ? "" : hidden)
          .children(Icon(h, "check"), "Copied"),
      ),
  );
};

/** Switches the whole page between Twitch and Discord syntax. */
export const PlatformPicker = (h: Builder, platform: Platform, key: string) =>
  PlatformToggle(h, {
    key,
    props: {
      value: [platform],
      items: Arr.map(Platform.literals, (value) => ({ value })),
    },
    // Pressing the current platform asks for none, which keeps it.
    onEmit: ({ value }) =>
      Option.getOrUndefined(
        Option.map(Arr.head(value), (next) =>
          LandingMessage.SelectedPlatform({ platform: next }),
        ),
      ),
    view: (group) =>
      group
        .root(h.div.attr("aria-label", "Chat platform"))
        .class(
          "relative inline-grid grid-cols-2 rounded-full bg-ground-raised p-1",
        )
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class(
              "absolute inset-y-1 left-1 w-[calc(50%-4px)] rounded-full bg-ground-border transition-[translate] duration-250 ease-out",
              platform === "discord" ? "translate-x-full" : "translate-x-0",
            ),
          Arr.map(Platform.literals, (value) =>
            group
              .item({ element: h.button, value })
              .class(
                "relative flex min-h-10 items-center justify-center gap-2 rounded-full px-4 text-[15px] font-semibold text-ground-muted transition-[color,scale] duration-150 ease-out active:scale-[.97] data-pressed:text-ground-foreground hover-fine:text-ground-foreground",
              )
              .children(PlatformIcon(h, value), platformName[value]),
          ),
        ),
  });
