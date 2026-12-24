import { Route } from "effect/ui";

export const AppRoute = Route.union({
  Home: Route.make("/"),
  Connect: Route.make("/connect"),
  Owner: Route.make("/owner"),
  NotFound: Route.make("/*"),
});

export type AppRoute = typeof AppRoute.Type;

/**
 * Served by the Website Worker rather than the client router. Links to it need
 * `nativeNavigation`, because the `NotFound` route also matches this path.
 */
export const enrollmentPath = "/oauth/twitch/enroll";

export const ownerPath = "/owner";

/** Starts the owner's Twitch sign-in. Served by the Worker, like enrollment. */
export const ownerSignInPath = "/oauth/twitch/owner";

/** The owner page's private endpoints. */
export const ownerApi = {
  status: "/api/owner/status",
  repair: "/api/owner/repair",
  signOut: "/api/owner/sign-out",
} as const;
