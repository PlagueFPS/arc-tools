import type { Html } from "effect/ui/html";

import icon96 from "../assets/icon-96.webp";
import icon144 from "../assets/icon-144.webp";
import logo240 from "../assets/logo-240.webp";
import logo480 from "../assets/logo-480.webp";

/** The full logo, or only the robot where a phone's header has no room for it. */
export const BrandLogo = <M>(h: Html.H<M>) =>
  h.picture.children(
    h.source.attrs({
      media: "(max-width: 559px)",
      srcset: `${icon96} 2x, ${icon144} 3x`,
      width: "48",
      height: "38",
    }),
    h.img
      .attrs({
        src: logo240,
        srcset: `${logo240} 1x, ${logo480} 2x`,
        width: "240",
        height: "54",
        alt: "",
      })
      .class("block h-[38px] w-auto min-[560px]:h-[54px]"),
  );
