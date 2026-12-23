import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { Window } from "happy-dom";
import { afterEach, test, vi } from "vitest";

import { BrowserStorageLayer } from "../lib/storage";
import {
  ApplyTheme,
  ChooseTheme,
  RestoreTheme,
  ThemeCommands,
} from "./commands";
import { type Theme, themeColor, themeHead, themeStorageKey } from "./theme";

// Built per use, so each test sees the storage it set up.
const withStorage = <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<typeof ThemeCommands>>,
) =>
  effect.pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- Each test owns its browser storage.
    Effect.provide(
      ThemeCommands.pipe(
        Layer.provide(Layer.fresh(Layer.suspend(() => BrowserStorageLayer))),
      ),
    ),
  );

const choose = (theme: Theme) =>
  withStorage(Effect.suspend(() => ChooseTheme.make({ theme }).effect));

const restore = withStorage(Effect.suspend(() => RestoreTheme.make().effect));

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.classList.remove("light", "dark");
  localStorage.clear();
  document.head.innerHTML = "";
});

const themeMetas = () => document.querySelectorAll('meta[name="theme-color"]');

it.live.each([
  { chosen: "dark", original: "light" },
  { chosen: "light", original: "dark" },
] as const)("choosing a theme shows and saves it: %j", (themes) =>
  Effect.gen(function* () {
    document.head.innerHTML = themeHead;
    const stylesBefore = document.head.querySelectorAll("style").length;

    yield* choose(themes.chosen);
    expect(document.documentElement.classList.contains(themes.chosen)).toBe(
      true,
    );
    expect(localStorage.getItem(themeStorageKey)).toBe(
      JSON.stringify(themes.chosen),
    );

    for (const meta of themeMetas())
      expect(meta.getAttribute("content")).toBe(themeColor[themes.chosen]);
    expect(document.head.querySelectorAll("style")).toHaveLength(stylesBefore);

    yield* choose(themes.original);
    expect(document.documentElement.className).toBe(themes.original);
    expect(localStorage.getItem(themeStorageKey)).toBe(
      JSON.stringify(themes.original),
    );
  }),
);

it.live("choosing a theme works when storage rejects writes", () =>
  Effect.gen(function* () {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    yield* choose("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.head.querySelector("style")).toBeNull();
  }),
);

it.live.each([
  { stored: '"light"', expected: Option.some<Theme>("light") },
  { stored: '"dark"', expected: Option.some<Theme>("dark") },
  { stored: '"invalid"', expected: Option.none<Theme>() },
  { stored: "dark", expected: Option.none<Theme>() },
  { stored: "{", expected: Option.none<Theme>() },
  { stored: "null", expected: Option.none<Theme>() },
  { stored: null, expected: Option.none<Theme>() },
])("restores only a valid saved theme: $stored", ({ stored, expected }) =>
  Effect.gen(function* () {
    if (stored !== null) localStorage.setItem(themeStorageKey, stored);

    expect(yield* restore).toEqual(expected);
  }),
);

it.live("applying a theme does not save it", () =>
  Effect.gen(function* () {
    document.head.innerHTML = themeHead;
    yield* withStorage(
      Effect.suspend(() => ApplyTheme.make({ theme: "dark" }).effect),
    );
    expect(document.documentElement.className).toBe("dark");

    for (const meta of themeMetas())
      expect(meta.getAttribute("content")).toBe(themeColor.dark);
    expect(localStorage.getItem(themeStorageKey)).toBeNull();
  }),
);

it.live("an unreadable storage means no saved theme", () =>
  Effect.gen(function* () {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    expect(yield* restore).toEqual(Option.none());
  }),
);

it.live("denied access to the storage object does not block the switch", () =>
  Effect.gen(function* () {
    vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("Storage denied", "SecurityError");
    });
    expect(yield* restore).toEqual(Option.none());
    yield* choose("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  }),
);

test.each([
  { stored: '"light"', expected: "light" },
  { stored: '"dark"', expected: "dark" },
  { stored: '"invalid"', expected: "" },
  { stored: "{", expected: "" },
  { stored: null, expected: "" },
])(
  "pre-paint bootstrap applies only a valid override: $stored",
  async ({ stored, expected }) => {
    const browser = new Window({
      url: "https://bot.invalid/",
      settings: {
        enableJavaScriptEvaluation: true,
        // Only the application-owned bootstrap runs in this isolated test window.
        suppressInsecureJavaScriptEnvironmentWarning: true,
      },
    });

    try {
      if (stored !== null)
        browser.localStorage.setItem(themeStorageKey, stored);
      browser.document.write(
        `<!doctype html><html><head>${themeHead}</head><body></body></html>`,
      );
      expect(browser.document.documentElement.className).toBe(expected);

      for (const meta of browser.document.querySelectorAll(
        'meta[name="theme-color"]',
      )) {
        const selected = expected || meta.getAttribute("data-theme");
        expect(meta.getAttribute("content")).toBe(
          selected === "dark" ? themeColor.dark : themeColor.light,
        );
      }
    } finally {
      await browser.happyDOM.close();
    }
  },
);
