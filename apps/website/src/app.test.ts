import { layer, expect } from "@effect/vitest";
import { Deferred, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, ssr } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { AppNoDeps } from "./App";
import { AppRoute } from "./routes";
import { ApplyTheme, ChooseTheme, RestoreTheme } from "./theme/commands";
import type { Theme } from "./theme/theme";

const { role } = HtmlLocator;

const status = { kind: "ready", login: "raider" };

const EnrollmentHttp = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(status))),
  ),
);

/** Theme commands without a document. The browser tests cover the real ones. */
const chosen: Theme[] = [];

const FakeTheme = Layer.mergeAll(
  RestoreTheme.toLayer(() => Effect.succeedSome<Theme>("dark")),
  ApplyTheme.toLayer(() => Effect.void),
  ChooseTheme.toLayer(({ theme }) =>
    Effect.sync(() => {
      chosen.push(theme);
    }),
  ),
);

const at = (url: string, http = EnrollmentHttp) =>
  Layer.mergeAll(
    Router.memory({ routes: AppRoute, url }),
    http,
    FakeTheme,
    KeyValueStore.layerMemory,
  ).pipe(Layer.provideMerge(TestHost.layer()));

const play = HtmlPlay.make(AppNoDeps, Router.props(AppRoute));

const heading = role("heading", { level: 1 });

layer(at("/"), { buildPerTest: true })("home", (it) => {
  it.effect("shows the landing page inside the shell", () =>
    Effect.gen(function* () {
      const app = yield* play;

      expect(app.root.head().title).toBe("ARCToolsBot · ARC Raiders chat bot");
      yield* app.expect(heading).toHaveText("The best ARC Raiders chat bot.");
      yield* app
        .expect(role("link", { name: "Skip to content" }))
        .toHaveAttributes({ href: "#main", rel: "external" });
      yield* app.expect(role("main")).toHaveAttribute("tabindex", "-1");
      yield* app
        .expect(role("link", { name: "Commands" }))
        .toHaveAttributes({ href: "/#commands", rel: "external" });
    }),
  );

  it.effect("the theme switcher picks the opposite of the saved theme", () =>
    Effect.gen(function* () {
      chosen.length = 0;
      const app = yield* play;

      yield* app.click(Locator.attr("id", "theme-switcher"));
      expect(chosen).toEqual(["light"]);
    }),
  );

  it.effect("hydrates what the server rendered", () =>
    Effect.gen(function* () {
      const result = yield* ssr(AppNoDeps, Router.props(AppRoute));

      expect(result.adopted).toContain("/App/Landing[/]");
    }),
  );
});

layer(at("/connect"), { buildPerTest: true })("connect", (it) => {
  it.effect("marks the current page and loads the session's status", () =>
    Effect.gen(function* () {
      const app = yield* play;

      expect(app.root.head().title).toBe("Connection status · ARCToolsBot");
      yield* app
        .expect(role("link", { name: "Connection status" }))
        .toHaveAttribute("aria-current", "page");
      yield* app
        .expect(Locator.text("ARCToolsBot is ready in raider's Twitch chat."))
        .toExist();
    }),
  );

  it.effect("the server renders the check without the session's status", () =>
    Effect.gen(function* () {
      const result = yield* ssr(AppNoDeps, Router.props(AppRoute));

      expect(result.html).toContain(
        "Checking the connection session in this browser.",
      );
      expect(result.html).not.toContain("raider's");
      expect(result.adopted).toContain("/App/Connection[/connect]");
    }),
  );
});

layer(at("/missing"), { buildPerTest: true })("unknown page", (it) => {
  it.effect("says so and links home", () =>
    Effect.gen(function* () {
      const app = yield* play;

      expect(app.root.head().title).toBe("Page not found · ARCToolsBot");
      yield* app.expect(heading).toHaveText("Nothing to loot here.");
      yield* app
        .expect(role("link", { name: "Back to ARCToolsBot" }))
        .toHaveAttribute("href", "/");
    }),
  );
});

layer(TestHost.layer(), { buildPerTest: true })("navigation", (it) => {
  it.effect("leaving Connect interrupts its request", () =>
    Effect.gen(function* () {
      const interrupted = yield* Deferred.make<void>();

      const waiting = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() =>
          Effect.never.pipe(
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const app = yield* play;
        const router = yield* Router.Router;

        yield* app.expect(role("button", { name: "Checking…" })).toExist();
        yield* router.push(AppRoute.Home());
        yield* app.expect(heading).toHaveText("The best ARC Raiders chat bot.");
        yield* Deferred.await(interrupted);
      }).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- This test owns its HTTP client.
        Effect.provide(
          Layer.mergeAll(
            Router.memory({ routes: AppRoute, url: "/connect" }),
            waiting,
            FakeTheme,
          ),
        ),
      );
    }),
  );
});
