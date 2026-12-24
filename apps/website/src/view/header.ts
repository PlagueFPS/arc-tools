import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Tooltip } from "effect/ui/kit";

import { Button } from "../components/ui/button";
import { AppRoute } from "../routes";
import {
  type ThemeState,
  effectiveTheme,
  themeTransitionKey,
} from "../theme/theme";
import { BrandMark, Icon } from "./icons";
import { nativeNavigation, wrap } from "./shared";

const iconMotion =
  "[grid-area:1/1] grid place-items-center transition-[opacity,rotate,scale,filter] duration-250 ease-out group-focus-visible:transition-none";

const themeTransition = `data-${themeTransitionKey}`;

/** Follows the page's theme in CSS, so it is right before the page hydrates. */
const ThemeLabel = <M>(h: Html.H<M>) => [
  h.span.class("dark:hidden").children("Switch to night"),
  h.span.class("hidden dark:inline").children("Switch to day"),
];

const ThemeSwitcher = <M>(
  h: Html.H<M>,
  options: {
    readonly theme: ThemeState;
    readonly hintOpen: boolean;
    readonly onToggle: M;
    readonly onHint: (open: boolean) => M;
  },
) =>
  Tooltip(h, {
    props: { open: options.hintOpen, sideOffset: 8, align: "end" },
    onEmit: {
      RequestedOpen: () => options.onHint(true),
      RequestedClose: () => options.onHint(false),
    },
    view: (tooltip) =>
      h.div.children(
        Button(h, {
          element: tooltip.trigger(h.button.id("theme-switcher")),
          variant: "secondary",
          props: {
            disabled:
              !options.theme.restored ||
              Option.isNone(effectiveTheme(options.theme)),
          },
          onPress: options.onToggle,
        })
          .class("group size-11 min-h-11 px-0")
          .children(
            h.span.class("sr-only").children(ThemeLabel(h)),
            h.span.class("grid").children(
              h.span
                .attr(themeTransition, "")
                .class(
                  iconMotion,
                  "dark:-rotate-90 dark:scale-[.6] dark:opacity-0 dark:blur-[2px]",
                )
                .children(Icon(h, "light", "size-5")),
              h.span
                .attr(themeTransition, "")
                .class(
                  iconMotion,
                  "rotate-90 scale-[.6] opacity-0 blur-[2px] dark:rotate-0 dark:scale-100 dark:opacity-100 dark:blur-none",
                )
                .children(Icon(h, "dark", "size-5")),
            ),
          ),
        tooltip
          .positioner(h.div)
          .children(
            tooltip
              .popup(h.div)
              .class(
                "origin-(--transform-origin) rounded-lg bg-foreground px-3 py-1.5 text-sm font-medium text-background transition-[opacity,scale] duration-125 ease-out data-instant:duration-0 starting:scale-[.97] starting:opacity-0",
              )
              .children(ThemeLabel(h)),
          ),
      ),
  });

const NavLink = <M>(h: Html.H<M>, isCurrent: boolean) =>
  h.a
    .attr("aria-current", isCurrent ? "page" : undefined)
    .class(
      "flex min-h-11 items-center rounded-full px-3 text-[15px] max-[360px]:px-2 font-semibold underline-offset-[6px] tablet:px-4 tablet:text-base",
      isCurrent ? "underline decoration-2" : "hover-fine:underline",
    );

export const Header = <M>(
  h: Html.H<M>,
  options: {
    readonly route: AppRoute;
    readonly theme: ThemeState;
    readonly themeHintOpen: boolean;
    readonly onToggleTheme: M;
    readonly onThemeHint: (open: boolean) => M;
  },
) =>
  h.header
    .class(wrap, "flex h-20 shrink-0 items-center justify-between gap-2")
    .children(
      h.a
        .attr("href", AppRoute.Home.href())
        .attr("aria-label", "ARCToolsBot home")
        .class("sign-sm flex min-h-11 items-center gap-2.5 text-xl")
        .children(
          BrandMark(h),
          h.span.class("max-[430px]:sr-only").children("ARCToolsBot"),
        ),
      h.div.class("flex items-center gap-1 tablet:gap-2").children(
        h.nav
          .attr("aria-label", "Main navigation")
          .class("flex items-center")
          .children(
            NavLink(h, false)
              .attr("href", `${AppRoute.Home.href()}#commands`)
              .attr("rel", nativeNavigation)
              .children("Commands"),
            NavLink(h, AppRoute.guards.Connect(options.route))
              .attr("href", AppRoute.Connect.href())
              .children(
                h.span(
                  "Connection",
                  h.span.class("max-tablet:sr-only").children(" status"),
                ),
              ),
          ),
        ThemeSwitcher(h, {
          theme: options.theme,
          hintOpen: options.themeHintOpen,
          onToggle: options.onToggleTheme,
          onHint: options.onThemeHint,
        }),
      ),
    );
