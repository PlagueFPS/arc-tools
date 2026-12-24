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
import { Owner } from "./owner/Owner";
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
import { NotFound } from "./view/notFound";
import { nativeNavigation, wrap } from "./view/shared";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  ClickedToggleTheme: {},
  RestoredTheme: { theme: Schema.Option(Theme) },
  ChangedSystemTheme: { theme: Theme },
  RequestedThemeHint: { open: Schema.Boolean },
});

/** The shell every page shares. It owns the route and the color theme. */
export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({
    route: AppRoute,
    theme: ThemeState,
    themeHintOpen: Schema.Boolean,
  }),
  message: AppMessage,
}).make({
  init: ($) =>
    $.set({
      route: $.props.route,
      theme: initialThemeState(),
      themeHintOpen: false,
    }).run(
      RestoreTheme.make().pipe(
        Command.map((theme) => AppMessage.RestoredTheme({ theme })),
      ),
    ),
  update: {
    RequestedThemeHint: ($, { open }) => $.evolve({ themeHintOpen: open }),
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
        Owner: () => "Bot status · ARCToolsBot",
        NotFound: () => "Page not found · ARCToolsBot",
      }),
    ),
  ],
  view: (h, { route, theme, themeHintOpen }) =>
    h.div.class("flex min-h-dvh flex-col bg-background").children(
      h.a
        .attr("href", "#main")
        .attr("rel", nativeNavigation)
        .class(
          "absolute -top-[100px] left-5 z-10 rounded-full bg-foreground px-5 py-3 text-background focus:top-4",
        )
        .children("Skip to content"),
      Header(h, {
        route,
        theme,
        themeHintOpen,
        onToggleTheme: AppMessage.ClickedToggleTheme(),
        onThemeHint: (open) => AppMessage.RequestedThemeHint({ open }),
      }),
      h.main
        .id("main")
        .attr("tabindex", "-1")
        .class("flex grow flex-col outline-none")
        .children(
          AppRoute.match(route, {
            Home: (route) => Landing(h, { key: AppRoute.printPath(route) }),
            Connect: (route) =>
              Connection(h, { key: AppRoute.printPath(route) }),
            Owner: (route) => Owner(h, { key: AppRoute.printPath(route) }),
            NotFound: () => NotFound(h),
          }),
        ),
      h.footer
        .class("on-ground bg-ground text-[15px] text-ground-muted")
        .children(
          h.div
            .class(
              wrap,
              "flex flex-wrap justify-between gap-x-10 gap-y-2 py-10",
            )
            .children(
              h.p(
                "Data from the ",
                h.a
                  .attr("href", "https://metaforge.app/arc-raiders")
                  .class("text-ground-foreground underline underline-offset-4")
                  .children("Metaforge ARC Raiders API"),
              ),
              h.p("Community project, not affiliated with Embark Studios"),
            ),
        ),
    ),
});

export const App = AppNoDeps.pipe(Component.provide(ThemeCommands));
