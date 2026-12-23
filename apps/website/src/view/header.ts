import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { cn } from "../lib/utils";
import { AppRoute } from "../routes";
import {
  type ThemeState,
  effectiveTheme,
  themeTransitionKey,
} from "../theme/theme";
import { BrandMark, ThemeIcon } from "./icons";
import { nativeNavigation, wrap } from "./shared";

/** Matches the command filter's indicator so the site moves with one voice. */
const iconMotion =
  "[grid-area:1/1] grid place-items-center transition-[opacity,rotate,scale,filter] duration-250 ease-[cubic-bezier(.23,1,.32,1)] group-focus-visible:transition-none";

const themeTransition = `data-${themeTransitionKey}`;

const ThemeSwitcher = <M>(
  h: Html.H<M>,
  options: { readonly theme: ThemeState; readonly onToggle: M },
) =>
  h.button
    .id("theme-switcher")
    .attr("type", "button")
    .disabled(
      !options.theme.restored || Option.isNone(effectiveTheme(options.theme)),
    )
    .on("click", options.onToggle)
    .class(
      "group -mr-[11px] grid size-10 place-items-center rounded-[5px] text-muted-foreground transition-[color,background-color,scale] duration-150 ease-out hover:bg-muted hover:text-foreground [&:active:not(:focus-visible)]:scale-[.95] max-[620px]:-mr-2.5",
    )
    .children(
      h.span.class("sr-only dark:hidden").children("Switch to dark theme"),
      h.span
        .class("sr-only hidden dark:block")
        .children("Switch to light theme"),
      h.span
        .attr(themeTransition, "")
        .class(
          iconMotion,
          "dark:-rotate-90 dark:scale-[.6] dark:opacity-0 dark:blur-[2px]",
        )
        .children(ThemeIcon(h, "light")),
      h.span
        .attr(themeTransition, "")
        .class(
          iconMotion,
          "rotate-90 scale-[.6] opacity-0 blur-[2px] dark:rotate-0 dark:scale-100 dark:opacity-100 dark:blur-none",
        )
        .children(ThemeIcon(h, "dark")),
    );

const NavLink = <M>(h: Html.H<M>, isCurrent: boolean) =>
  h.a
    .attr("aria-current", isCurrent ? "page" : undefined)
    .class(
      "text-[15px] hover:text-foreground max-[620px]:text-sm",
      isCurrent
        ? "text-foreground underline underline-offset-4"
        : "text-muted-foreground",
    );

export const Header = <M>(
  h: Html.H<M>,
  options: {
    readonly route: AppRoute;
    readonly theme: ThemeState;
    readonly onToggleTheme: M;
  },
) =>
  h.header
    .class(
      cn(
        wrap,
        "flex h-24 items-center justify-between gap-3 border-b border-border max-[620px]:h-[76px]",
      ),
    )
    .children(
      h.a
        .attr("href", AppRoute.Home.href())
        .attr("aria-label", "ARCToolsBot home")
        .class(
          "flex items-center gap-2.5 text-2xl font-bold tracking-[-1px] max-[620px]:text-xl",
        )
        .children(BrandMark(h), "ARCToolsBot"),
      h.div.class("flex items-center gap-5 max-[620px]:gap-3").children(
        h.nav
          .attr("aria-label", "Main navigation")
          .class("flex items-center gap-[30px] text-[15px]")
          .children(
            AppRoute.guards.Home(options.route)
              ? NavLink(h, false)
                  .attr("href", `${AppRoute.Home.href()}#commands`)
                  .attr("rel", nativeNavigation)
                  .children("Commands")
              : NavLink(h, AppRoute.guards.Connect(options.route))
                  .attr("href", AppRoute.Connect.href())
                  .children("Connection status"),
          ),
        ThemeSwitcher(h, {
          theme: options.theme,
          onToggle: options.onToggleTheme,
        }),
      ),
    );
