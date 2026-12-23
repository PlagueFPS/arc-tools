import type { Html } from "effect/ui/html";

import { buttonVariants } from "../components/ui/button";
import { cn } from "../lib/utils";
import { enrollmentPath } from "../routes";

/**
 * The `rel` that keeps a link out of the client router. Enrollment needs it
 * because the Worker serves that path. In-page links need it because the router
 * scrolls to a `#hash` without moving keyboard focus there, as the browser does.
 */
export const nativeNavigation = "external";

export const wrap =
  "mx-auto w-[min(1180px,calc(100%-80px))] max-[900px]:w-[calc(100%-40px)]";

export const contentPage = cn(
  wrap,
  "min-h-[calc(100vh-195px)] max-w-[740px] py-[35px] pb-[55px] tablet:pt-[58px] tablet:pb-[85px]",
);

export const pageTitle =
  "mt-[35px] mb-[23px] font-heading text-[clamp(36px,5vw,50px)] font-semibold leading-[1.15] tracking-[-2px]";

export const primaryButton = buttonVariants({ size: "lg" });

export const Eyebrow = <M>(h: Html.H<M>) =>
  h.p.class(
    "flex items-center gap-2 text-[10px] font-bold leading-[1.7] tracking-[1.8px] text-foreground",
  );

/** Starts enrollment with a full page load, since the Worker answers with a redirect to Twitch. */
export const ConnectLink = <M>(h: Html.H<M>) =>
  h.a
    .attr("href", enrollmentPath)
    .attr("rel", nativeNavigation)
    .class(primaryButton)
    .children(
      "Connect Twitch",
      h.span.attr("aria-hidden", "true").children("↗"),
    );
