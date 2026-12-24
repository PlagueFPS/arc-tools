import { Effect, HashMap, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { chatAnswerPath, chatNamesPath } from "../routes.js";
import { botClient, canonicalWebsiteOrigin, chatAllowance } from "./bot.js";
import { chatHttp } from "./chat.js";
import { enrollmentHead, websiteHttp } from "./enrollment.js";

const http = websiteHttp(botClient, canonicalWebsiteOrigin);

const handlers = HashMap.make(
  ["/oauth/twitch/enroll", http.begin],
  ["/oauth/twitch/enroll/status", http.status],
  ["/oauth/twitch/callback", http.callback],
);

export const enrollmentResponse = Effect.fnUntraced(function* (
  request: Request,
) {
  const path = new URL(request.url).pathname;

  if (path === "/oauth/twitch/enroll/leave")
    return Option.some(yield* http.leave(request));
  const handler = HashMap.get(handlers, path);

  if (Option.isNone(handler)) return Option.none<Response>();

  if (request.method !== "GET") return Option.some(enrollmentHead());

  return Option.some(yield* handler.value(request));
});

const enrollmentRoute = (path: HttpRouter.PathInput) =>
  HttpRouter.add("*", path, (request) =>
    HttpServerRequest.toWeb(request).pipe(
      Effect.flatMap(enrollmentResponse),
      Effect.map(
        Option.match({
          onNone: () => HttpServerResponse.empty({ status: 404 }),
          // Raw keeps the response as written, including its Set-Cookie header.
          onSome: (response) => HttpServerResponse.raw(response),
        }),
      ),
    ),
  );

/**
 * The browser's enrollment endpoints. They accept every method so each one can
 * reject the wrong ones itself: the router would otherwise serve HEAD through
 * the GET handler and create an enrollment intent.
 */
export const EnrollmentRoutes = Layer.mergeAll(
  enrollmentRoute("/oauth/twitch/enroll"),
  enrollmentRoute("/oauth/twitch/enroll/status"),
  enrollmentRoute("/oauth/twitch/enroll/leave"),
  enrollmentRoute("/oauth/twitch/callback"),
);

const chat = chatHttp(botClient, chatAllowance);

const chatRoute = (
  path: HttpRouter.PathInput,
  respond: (request: Request) => Effect.Effect<Response>,
) =>
  HttpRouter.add("*", path, (request) =>
    HttpServerRequest.toWeb(request).pipe(
      Effect.flatMap(respond),
      Effect.map((response) => HttpServerResponse.raw(response)),
    ),
  );

/** What the home page's chat asks. */
export const ChatRoutes = Layer.mergeAll(
  chatRoute(chatAnswerPath, chat.answer),
  chatRoute(chatNamesPath, chat.names),
);

const pageMethodNotAllowed = HttpServerResponse.empty({
  status: 405,
  headers: { Allow: "GET, HEAD" },
});

/** Pages are read-only. Without these the router answers 404. */
export const PageMethodRoutes = Layer.mergeAll(
  HttpRouter.add("POST", "/*", pageMethodNotAllowed),
  HttpRouter.add("PUT", "/*", pageMethodNotAllowed),
  HttpRouter.add("PATCH", "/*", pageMethodNotAllowed),
  HttpRouter.add("DELETE", "/*", pageMethodNotAllowed),
  HttpRouter.add("OPTIONS", "/*", pageMethodNotAllowed),
);
