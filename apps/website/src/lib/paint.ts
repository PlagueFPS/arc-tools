import { Effect } from "effect";

/** Resolves once the browser has painted the changes made before it ran. */
export const afterPaint = Effect.callback<void>((resume) => {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => resume(Effect.void));
  });

  return Effect.sync(() => cancelAnimationFrame(frame));
});
