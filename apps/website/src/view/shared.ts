import type { Html } from "effect/ui/html";

import { type ButtonVariant, buttonVariants } from "../components/ui/button";
import { enrollmentPath } from "../routes";
import { PlatformIcon } from "./icons";

/**
 * The `rel` that keeps a link out of the client router. Enrollment needs it
 * because the Worker serves that path. In-page links need it because the router
 * scrolls to a `#hash` without moving keyboard focus there, as the browser does.
 */
export const nativeNavigation = "external";

export const wrap = "mx-auto w-[min(1180px,calc(100%-40px))]";

/** Starts enrollment with a full page load, since the Worker answers with a redirect to Twitch. */
export const TwitchLink = <M>(h: Html.H<M>, variant: ButtonVariant) =>
  h.a
    .attr("href", enrollmentPath)
    .attr("rel", nativeNavigation)
    .class(buttonVariants({ variant }))
    .children(PlatformIcon(h, "twitch"));

export const DiscordLink = <M>(h: Html.H<M>, variant: ButtonVariant) =>
  h.a
    .attr("href", import.meta.env.VITE_DISCORD_INSTALL_URL)
    .class(buttonVariants({ variant }))
    .children(PlatformIcon(h, "discord"));

/** The heading above a page's horizon. */
export const SkyHeading = <M>(h: Html.H<M>) =>
  h.h1.class("sign mx-auto text-[clamp(38px,5.4vw,84px)]");
