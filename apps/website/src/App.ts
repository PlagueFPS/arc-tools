import { Option, Schema } from "effect";
import {
  Command,
  Component,
  Head,
  Router,
  UiSchema,
  UiStruct,
} from "effect/ui";
import { Html, HtmlHead, HtmlSubscription } from "effect/ui/html";

import { Connection } from "./connection/Connection";
import { Landing } from "./landing/Landing";
import { AppRoute } from "./routes";
import {
  ApplyTheme,
  ChooseTheme,
  RestoreTheme,
  ThemeCommands,
} from "./theme/commands";
import {
  Theme,
  ThemeState,
  effectiveTheme,
  initialThemeState,
} from "./theme/theme";
import { Header } from "./view/header";
import { BrandMark } from "./view/icons";
import { NotFound } from "./view/notFound";
import { nativeNavigation, wrap } from "./view/shared";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedToggleTheme: {},
  RestoredTheme: { theme: Schema.Option(Theme) },
  ChangedSystemTheme: { theme: Theme },
});

/** The shell every page shares. It owns the route and the color theme. */
export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute, theme: ThemeState }),
  message: AppMessage,
}).make({
  init: ($) =>
    $.set({ route: $.props.route, theme: initialThemeState() }).run(
      RestoreTheme.make().pipe(
        Command.map((theme) => AppMessage.RestoredTheme({ theme })),
      ),
    ),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    ClickedToggleTheme: ($) =>
      Option.match(effectiveTheme($.model.theme), {
        onNone: () => $.set($.model),
        onSome: (current) => {
          const theme: Theme = current === "dark" ? "light" : "dark";

          return $.evolve({
            theme: UiStruct.evolve({ override: Option.some(theme) }),
          }).run(ChooseTheme.make({ theme }));
        },
      }),
    RestoredTheme: ($, { theme }) => {
      const restored = UiStruct.evolve($.model.theme, {
        restored: true,
        override: Option.orElse($.model.theme.override, () => theme),
      });

      const next = $.evolve({ theme: restored });

      // A choice made while storage was loading is already on screen.
      return Option.isSome($.model.theme.override)
        ? next
        : Option.match(effectiveTheme(restored), {
            onNone: () => next,
            onSome: (selected) =>
              next.run(ApplyTheme.make({ theme: selected })),
          });
    },
    ChangedSystemTheme: ($, { theme }) => {
      const next = $.evolve({
        theme: UiStruct.evolve({ system: Option.some(theme) }),
      });

      return $.model.theme.restored && Option.isNone($.model.theme.override)
        ? next.run(ApplyTheme.make({ theme }))
        : next;
    },
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route }),
    ),
    HtmlSubscription.onMediaQuery("(prefers-color-scheme: dark)", (dark) =>
      AppMessage.ChangedSystemTheme({ theme: dark ? "dark" : "light" }),
    ),
  ],
  head: ({ model }) => [
    HtmlHead.lang("en"),
    Head.title(
      AppRoute.match(model.route, {
        Home: () => "ARCToolsBot · ARC Raiders chat bot",
        Connect: () => "Connection status · ARCToolsBot",
        NotFound: () => "Page not found · ARCToolsBot",
      }),
    ),
  ],
  view: (h, { route, theme }) =>
    h.div.class("min-h-screen bg-background pb-[110px]").children(
      h.a
        .attr("href", "#main")
        .attr("rel", nativeNavigation)
        .class(
          "absolute -top-[100px] left-5 z-10 bg-primary p-3 text-primary-foreground focus:top-[15px]",
        )
        .children("Skip to content"),
      Header(h, {
        route,
        theme,
        onToggleTheme: AppMessage.ClickedToggleTheme(),
      }),
      h.main
        .id("main")
        .attr("tabindex", "-1")
        .children(
          AppRoute.match(route, {
            Home: (route) => Landing(h, { key: AppRoute.printPath(route) }),
            Connect: (route) =>
              Connection(h, { key: AppRoute.printPath(route) }),
            NotFound: () => NotFound(h),
          }),
        ),
      h.footer
        .class(
          wrap,
          "flex justify-between gap-6 border-t border-border pt-[25px] text-[13px] text-muted-foreground max-[620px]:flex-col max-[620px]:gap-2",
        )
        .children(
          h.span
            .class("flex items-center gap-1.5")
            .children(
              BrandMark(h, "size-[18px]"),
              "ARCToolsBot · Powered by the Metaforge ARC Raiders API",
            ),
          h.span("Community project. Not affiliated with Embark Studios."),
        ),
    ),
});

export const App = AppNoDeps.pipe(Component.provide(ThemeCommands));
