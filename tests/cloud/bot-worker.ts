import { Effect } from "effect";

import { botLayer } from "../../apps/bot/src/bot.js";
import { botRequestObservation, botTestBindings } from "./bot-composition.js";

/** The Bot entry for synthetic tenant stages, with fixture providers and request observation. */
export default botLayer(import.meta.url, (identity) =>
  botTestBindings(identity).pipe(
    Effect.map((bindings) => ({
      bindings,
      observe: () => botRequestObservation(identity),
    })),
  ),
);
