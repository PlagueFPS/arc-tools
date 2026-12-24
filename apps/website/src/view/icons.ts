import { Array as Arr } from "effect";
import type { Html } from "effect/ui/html";

const paths = {
  twitch:
    "M4 2h18v13l-5 5h-5l-3 3v-3H3V6zm2 2v13h5v3l3-3h4l2-2V4zm5 3h2v6h-2zm5 0h2v6h-2z",
  discord:
    "M19.7 5.3a18 18 0 0 0-4.4-1.4l-.5 1a16 16 0 0 0-5.6 0l-.5-1a18 18 0 0 0-4.4 1.4C1.5 9.5.7 13.6 1.1 17.7a18 18 0 0 0 5.5 2.8l1.1-1.8-1.7-.8.4-.3a14 14 0 0 0 11.2 0l.4.3-1.7.8 1.1 1.8a18 18 0 0 0 5.5-2.8c.5-4.8-.8-8.9-3.2-12.4zM8 14.9c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm8 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z",
};

export const PlatformIcon = <M>(h: Html.H<M>, platform: keyof typeof paths) =>
  h.svg
    .attr("viewBox", "0 0 24 24")
    .attr("aria-hidden", "true")
    .class("size-5 shrink-0 fill-current")
    .children(h.path.attr("d", paths[platform]));

const markArcs = [
  { fill: "var(--dusk-1)", d: "M0 24a16 16 0 0 1 32 0z" },
  { fill: "var(--dusk-2)", d: "M3 24a13 13 0 0 1 26 0z" },
  { fill: "var(--dusk-3)", d: "M6 24a10 10 0 0 1 20 0z" },
  { fill: "var(--ground)", d: "M9 24a7 7 0 0 1 14 0z" },
];

/** The horizon, small. */
export const BrandMark = <M>(h: Html.H<M>, className = "w-9") =>
  h.svg
    .attr("viewBox", "0 8 32 16")
    .attr("aria-hidden", "true")
    .class(className, "shrink-0")
    .children(Arr.map(markArcs, ({ fill, d }) => h.path.attrs({ fill, d })));

const strokes = {
  light: [
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
    "M12 2v2",
    "M12 20v2",
    "m4.93 4.93 1.41 1.41",
    "m17.66 17.66 1.41 1.41",
    "M2 12h2",
    "M20 12h2",
    "m6.34 17.66-1.41 1.41",
    "m19.07 4.93-1.41 1.41",
  ],
  dark: ["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"],
  chevron: ["m6 9 6 6 6-6"],
  check: ["m5 12.5 4.5 4.5L19 7.5"],
  copy: [
    "M9 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2",
    "M4 15a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2",
  ],
  send: ["M12 19V5", "m5 12 7-7 7 7"],
  plus: ["M12 5v14", "M5 12h14"],
};

export const Icon = <M>(
  h: Html.H<M>,
  name: keyof typeof strokes,
  className = "size-[18px]",
) =>
  h.svg
    .attr("viewBox", "0 0 24 24")
    .attr("aria-hidden", "true")
    .class(
      className,
      "shrink-0 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]",
    )
    .children(Arr.map(strokes[name], (d) => h.path.attr("d", d)));
