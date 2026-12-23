import { Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import { afterPaint } from "../lib/paint";
import {
  StoredTheme,
  Theme,
  themeColor,
  themeStorageKey,
  themeTransitionKey,
} from "./theme";

const paintTheme = (theme: Theme) =>
  Effect.sync(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(theme);

    for (const meta of document.querySelectorAll<HTMLMetaElement>(
      'meta[name="theme-color"]',
    )) {
      meta.content = themeColor[theme];
    }
  });

/**
 * Swaps every color at once. Without the freeze, elements with their own
 * transitions would fade at different speeds and the page would smear. The
 * toggle's icon opts out so it still morphs.
 */
const freezeTransitions = Effect.acquireRelease(
  Effect.sync(() => {
    const style = document.createElement("style");
    style.textContent = `*:not([data-${themeTransitionKey}]),*::before,*::after{transition:none!important}`;
    document.head.appendChild(style);

    return style;
  }),
  (style) => afterPaint.pipe(Effect.andThen(Effect.sync(() => style.remove()))),
);

const setTheme = (theme: Theme) =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* freezeTransitions;
      yield* paintTheme(theme);
      // Commit the new colors while transitions are still disabled.
      yield* Effect.sync(
        () => getComputedStyle(document.documentElement).color,
      );
    }),
  );

/** Reads the visitor's saved choice. Anything unreadable means "no choice". */
export class RestoreTheme extends Command.Service<RestoreTheme>()(
  "theme/RestoreTheme",
  { success: Schema.Option(Theme) },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const storage = yield* KeyValueStore.KeyValueStore;

      return () =>
        storage.get(themeStorageKey).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(StoredTheme)),
          Effect.asSome,
          Effect.orElseSucceed(() => Option.none<Theme>()),
        );
    }),
  );
}

/** Shows a theme without saving it, for system changes and restored choices. */
export class ApplyTheme extends Command.Service<ApplyTheme>()(
  "theme/ApplyTheme",
  { args: { theme: Theme } },
) {
  static readonly layer = this.toLayer(({ theme }) => setTheme(theme));
}

/** Shows the theme the visitor picked and saves it. */
export class ChooseTheme extends Command.Service<ChooseTheme>()(
  "theme/ChooseTheme",
  { args: { theme: Theme } },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const storage = yield* KeyValueStore.KeyValueStore;

      return ({ theme }) =>
        setTheme(theme).pipe(
          Effect.andThen(Schema.encodeEffect(StoredTheme)(theme)),
          Effect.flatMap((encoded) => storage.set(themeStorageKey, encoded)),
          Effect.ignore,
        );
    }),
  );
}

export const ThemeCommands = Layer.mergeAll(
  RestoreTheme.layer,
  ApplyTheme.layer,
  ChooseTheme.layer,
);
