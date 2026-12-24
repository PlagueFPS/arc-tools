import { Effect, HashMap, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { ownerApi, ownerSignInPath } from "../routes.js";
import { botClient, canonicalWebsiteOrigin, enrollmentAllowed } from "./bot.js";
import { enrollmentHead, websiteHttp } from "./enrollment.js";
import { isOwnerCallback, ownerHttp } from "./owner.js";

const http = websiteHttp(botClient, canonicalWebsiteOrigin, enrollmentAllowed);

const owner = ownerHttp(botClient, canonicalWebsiteOrigin, enrollmentAllowed);

const handlers = HashMap.make(
  ["/oauth/twitch/enroll", http.begin],
  ["/oauth/twitch/enroll/status", http.status],
  [
    "/oauth/twitch/callback",
    (request: Request) =>
      isOwnerCallback(request)
        ? owner.callback(request)
        : http.callback(request),
  ],
  [ownerSignInPath, owner.begin],
);

export const enrollmentResponse = Effect.fnUntraced(function* (
  request: Request,
) {
  const path = new URL(request.url).pathname;

  if (path === "/oauth/twitch/enroll/leave")
    return Option.some(yield* http.leave(request));

  // These check the method themselves, since some accept only POST.
  if (path === ownerApi.status)
    return Option.some(yield* owner.status(request));

  if (path === ownerApi.repair)
    return Option.some(yield* owner.repair(request));

  if (path === ownerApi.signOut)
    return Option.some(yield* owner.signOut(request));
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
 * The browser's enrollment and owner endpoints. They accept every method so each one can
 * reject the wrong ones itself: the router would otherwise serve HEAD through
 * the GET handler and create an enrollment intent.
 */
export const EnrollmentRoutes = Layer.mergeAll(
  enrollmentRoute("/oauth/twitch/enroll"),
  enrollmentRoute("/oauth/twitch/enroll/status"),
  enrollmentRoute("/oauth/twitch/enroll/leave"),
  enrollmentRoute("/oauth/twitch/callback"),
  enrollmentRoute(ownerSignInPath),
  enrollmentRoute(ownerApi.status),
  enrollmentRoute(ownerApi.repair),
  enrollmentRoute(ownerApi.signOut),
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
