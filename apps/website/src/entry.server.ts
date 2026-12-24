/// <reference types="effect/ui/html/HtmlServerViteDocument" />
import { Layer, String as Str } from "effect";
import { FetchHttpClient } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { layerHttp } from "effect/ui/html/HtmlServerHttp";
import { document } from "virtual:effect/ui/document";

import { App } from "./App";
import { AppRoute } from "./routes";
import {
  ChatRoutes,
  EnrollmentRoutes,
  PageMethodRoutes,
} from "./server/routes";
import { themeHead } from "./theme/theme";

const Pages = layerHttp(App, {
  routes: AppRoute,
  // The theme bootstrap must run before the stylesheet and the browser entry.
  document: (page) =>
    Str.replace("<!--theme-head-->", themeHead)(document(page)),
}).pipe(
  // Commands only run in the browser, so the server never uses these. They
  // satisfy the requirements that the page's command Layers declare.
  Layer.provide([FetchHttpClient.layer, KeyValueStore.layerMemory]),
);

export default Layer.mergeAll(
  Pages,
  PageMethodRoutes,
  EnrollmentRoutes,
  ChatRoutes,
);

/** Both pages render the same HTML for every visitor. */
export const prerender = [AppRoute.Home.href(), AppRoute.Connect.href()];
