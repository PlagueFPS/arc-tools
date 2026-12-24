import { Array as Arr } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { makeRadioGroup } from "effect/ui/kit";

import { Horizon, HorizonBands } from "../view/horizon";
import { ChatPanel } from "./chatPanel";
import { PlatformPicker } from "./controls";
import { Command, stopIndex, stops } from "./domain";
import { LandingMessage, type LandingModel } from "./message";
import { TurnDial, stopAngle } from "./turnDial";

type Builder = Html.H<LandingMessage>;

const CommandRadios = makeRadioGroup({ value: Command });

/** The dial's stops. Arrow keys move between them, and `TurnDial` adds dragging. */
const Stops = (h: Builder, model: LandingModel) => {
  const index = stopIndex(model.command);

  return CommandRadios(h, {
    key: "dial",
    props: {
      value: model.command,
      items: Arr.map(stops, (name) => ({ value: name })),
    },
    onEmit: {
      Picked: ({ value }) => LandingMessage.SelectedCommand({ command: value }),
    },
    view: (radios) =>
      radios
        .root(h.div)
        .attr("aria-label", "Commands to try")
        .class("horizon-disc dial")
        .style({ "--at": `${-index * stopAngle}deg` })
        .onMount(
          TurnDial({ index, count: stops.length }).pipe(
            Mount.map((next) => LandingMessage.TurnedDial({ index: next })),
          ),
        )
        .children(
          Arr.map(stops, (name, at) =>
            radios
              .radio({ element: h.button, value: name })
              .class(
                "dial-stop sign-sm flex h-11 items-center justify-center rounded-xl px-3 transition-[color] duration-200 ease-out",
                name === model.command
                  ? "text-signal-ink delay-75"
                  : "text-ground-muted hover-fine:text-ground-foreground",
              )
              .style({ "--angle": `${at * stopAngle}deg` })
              .children(name),
          ),
        ),
  });
};

/** The horizon as a rotary dial. Turning it plays that command in the chat below. */
export const Dial = (h: Builder, model: LandingModel) =>
  Horizon(h)
    .id("try")
    .attr("tabindex", "-1")
    .attrs({ role: "region", "aria-label": "Try the bot" })
    .children(
      HorizonBands(h),
      h.span
        .attr("aria-hidden", "true")
        .class("dial-window rounded-2xl bg-signal"),
      Stops(h, model),
      h.div
        .class(
          "horizon-face mx-auto flex w-[min(620px,100%-40px,var(--r)*.8)] flex-col items-center pb-14",
        )
        .children(
          ChatPanel(h, model),
          h.div
            .class("mt-6")
            .children(PlatformPicker(h, model.platform, "dial")),
        ),
    );
