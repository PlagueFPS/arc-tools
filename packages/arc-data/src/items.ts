import { Array as Arr, Effect, Option } from "effect";

import { ArcData, type ItemAPIParams } from "./data-service.js";
import { isCosmetic } from "./schema.js";

export type { ItemAPIParams } from "./data-service.js";

/** The best match. A partial name finds a cosmetic only if nothing else fits. */
export const getItem = Effect.fn("ArcData.getItem")(function* (
  params: ItemAPIParams,
) {
  const data = yield* ArcData;
  const result = yield* data.items(params);

  return Option.orElse(
    Arr.findFirst(result.value, (item) => !isCosmetic(item)),
    () => Arr.head(result.value),
  );
});
