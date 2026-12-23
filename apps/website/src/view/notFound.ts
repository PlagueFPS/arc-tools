import type { Html } from "effect/ui/html";

import { AppRoute } from "../routes";
import { Eyebrow, contentPage, pageTitle, primaryButton } from "./shared";

export const NotFound = <M>(h: Html.H<M>) =>
  h.section
    .class(contentPage)
    .children(
      Eyebrow(h).children("404 / OFF THE MAP"),
      h.h1.class(pageTitle).children("Nothing to loot here."),
      h.p
        .class("mb-6 text-muted-foreground")
        .children("This page could not be found."),
      h.a
        .attr("href", AppRoute.Home.href())
        .class(primaryButton)
        .children("Back to ARCToolsBot"),
    );
