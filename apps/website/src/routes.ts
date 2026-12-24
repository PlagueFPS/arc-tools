import { Route } from "effect/ui";

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Connect: Route.make("/connect"),
  NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

/**
 * Served by the Website Worker rather than the client router. Links to it need
 * `nativeNavigation`, because the `NotFound` route also matches this path.
 */
export const enrollmentPath = "/oauth/twitch/enroll";

/** The home page's chat. The Website Worker passes these on to Bot. */
export const chatAnswerPath = "/chat/answer";

export const chatNamesPath = "/chat/names";
