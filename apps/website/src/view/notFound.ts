import type { Html } from "effect/ui/html";

import { buttonVariants } from "../components/ui/button";
import { AppRoute } from "../routes";
import { Horizon, HorizonBands } from "./horizon";
import { SkyHeading, wrap } from "./shared";

export const NotFound = <M>(h: Html.H<M>) =>
  h.div.class("flex grow flex-col").children(
    h.div
      .class(wrap, "pt-10 pb-12 text-center tablet:pt-16")
      .children(SkyHeading(h).children("Nothing to loot here.")),
    Horizon(h, { signal: "off" })
      .class("grow")
      .children(
        HorizonBands(h),
        h.div
          .class(
            "horizon-face flex flex-col items-center px-5 pb-20 text-center",
          )
          .children(
            h.p
              .class("mb-7 text-lg text-ground-muted")
              .children("This page doesn’t exist, or it has moved."),
            h.a
              .attr("href", AppRoute.Home.href())
              .class(buttonVariants({ variant: "groundPrimary" }))
              .children("Back to ARCToolsBot"),
          ),
      ),
  );
