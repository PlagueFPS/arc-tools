import { Array as Arr } from "effect";
import type { Html } from "effect/ui/html";

/** Whether the light is up, has gone out, or pulses while something loads. */
export type Signal = "on" | "off" | "checking";

/** Dusk over the ground, from the sky's light down to the dark. */
const bands = ["bg-dusk-1", "bg-dusk-2", "bg-dusk-3", "bg-dusk-4"];

/** Together the bands take up `--rim`, which `styles.css` sets to match. */
const bandWidth = 0.085 / 4;

/** The ground, seen from topside. Chain the face onto it. */
export const Horizon = <M>(
  h: Html.H<M>,
  options: { readonly signal?: Signal } = {},
) =>
  h.div.class("horizon on-ground").attr("data-signal", options.signal ?? "on");

export const HorizonBands = <M>(h: Html.H<M>) => [
  ...Arr.map(bands, (color, index) =>
    h.span
      .attr("aria-hidden", "true")
      .class("horizon-disc horizon-band", color)
      .style({ "--from": `${index * bandWidth}`, "--order": `${index}` }),
  ),
  h.span
    .attr("aria-hidden", "true")
    .class("horizon-disc horizon-band horizon-ground bg-ground")
    .style({
      "--from": `${bands.length * bandWidth}`,
      "--order": `${bands.length}`,
    }),
];
