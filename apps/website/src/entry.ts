import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Router } from "effect/ui";
import { BrowserRouter, HtmlHydrate } from "effect/ui/html";

import { App } from "./App";
import { BrowserStorageLayer } from "./lib/storage";
import { AppRoute } from "./routes";

import "./styles.css";

const Main = Layer.suspend(() =>
  HtmlHydrate.hydrate(
    App,
    Router.props(AppRoute),
    document.getElementById("app")!,
    JSON.parse(document.getElementById("state")!.textContent!),
  ),
).pipe(
  Layer.provide([
    BrowserRouter.layer({ routes: AppRoute }),
    FetchHttpClient.layer,
    BrowserStorageLayer,
  ]),
);

Layer.launch(Main).pipe(Effect.runFork);
