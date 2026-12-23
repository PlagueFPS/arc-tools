import { expect, it } from "@effect/vitest";
import { Array as Arr, Effect, Option } from "effect";
import { Component } from "effect/ui";
import { Story } from "effect/ui/testing";

import { AppMessage, AppNoDeps } from "../App";
import { AppRoute } from "../routes";
import { ApplyTheme, ChooseTheme, RestoreTheme } from "./commands";
import { type Theme, effectiveTheme } from "./theme";

const app = Story.make(AppNoDeps, { route: AppRoute.Home() });

const system = (theme: Theme) => AppMessage.ChangedSystemTheme({ theme });

it.effect("system preference changes apply until a user picks a theme", () =>
  Effect.gen(function* () {
    const s = yield* app;

    s.resolve(RestoreTheme, Option.none())
      .send(system("dark"))
      .expectExact(ApplyTheme.make({ theme: "dark" }))
      .resolve(ApplyTheme, Component.noop);
    expect(effectiveTheme(s.model.theme)).toEqual(Option.some("dark"));

    s.send(system("light"))
      .expectExact(ApplyTheme.make({ theme: "light" }))
      .resolve(ApplyTheme, Component.noop)
      .send(AppMessage.ClickedToggleTheme())
      .expectExact(ChooseTheme.make({ theme: "dark" }))
      .resolve(ChooseTheme, Component.noop)
      .send(system("dark"))
      .expectNone()
      .send(system("light"))
      .expectNone();
    expect(s.model.theme.system).toEqual(Option.some("light"));
    expect(effectiveTheme(s.model.theme)).toEqual(Option.some("dark"));
  }),
);

it.effect.each([{ systemFirst: true }, { systemFirst: false }])(
  "a saved theme wins whichever arrives first: %j",
  ({ systemFirst }) =>
    Effect.gen(function* () {
      const s = yield* app;

      if (systemFirst)
        s.keepPending(RestoreTheme)
          .send(system("dark"))
          .expectExact(RestoreTheme);
      s.resolve(RestoreTheme, Option.some("light"))
        .expectExact(ApplyTheme.make({ theme: "light" }))
        .resolve(ApplyTheme, Component.noop);

      if (!systemFirst) s.send(system("dark")).expectNone();
      expect(effectiveTheme(s.model.theme)).toEqual(Option.some("light"));
    }),
);

it.effect("a late restore cannot replace a choice already made", () =>
  Effect.gen(function* () {
    const s = yield* app;

    s.keepPending(RestoreTheme)
      .send(system("light"))
      .keepPending(RestoreTheme)
      .send(AppMessage.ClickedToggleTheme())
      .resolve(ChooseTheme, Component.noop)
      .resolve(RestoreTheme, Option.some("light"))
      .expectNone();
    expect(effectiveTheme(s.model.theme)).toEqual(Option.some("dark"));
  }),
);

it.effect("without a saved theme the observed system theme applies", () =>
  Effect.gen(function* () {
    const s = yield* app;

    s.keepPending(RestoreTheme)
      .send(system("dark"))
      .resolve(RestoreTheme, Option.none())
      .expectExact(ApplyTheme.make({ theme: "dark" }))
      .resolve(ApplyTheme, Component.noop);
  }),
);

it.effect("toggling before any theme is known changes nothing", () =>
  Effect.gen(function* () {
    const s = yield* app;
    const before = s.model;

    s.resolve(RestoreTheme, Option.none())
      .send(AppMessage.ClickedToggleTheme())
      .expectNone();
    expect(s.model.theme.override).toEqual(before.theme.override);
    expect(Arr.length(s.pending)).toBe(0);
  }),
);
