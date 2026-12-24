import { Effect, Option, String as Str } from "effect";
import { HttpRouter } from "effect/http";
import { afterAll, expect, test, vi } from "vitest";

import website from "../entry.server";
import { enrollmentResponse } from "./routes";

const { handler: responseFor, dispose } = HttpRouter.toWebHandler(website, {
  disableLogger: true,
});

afterAll(dispose);

test.each([
  ["/", "Ask chat where the loot is."],
  ["/connect", "Checking the connection session in this browser."],
  ["/owner", "Looking up the bot and its channels."],
])(
  "%s renders public content without reading browser enrollment",
  async (path, copy) => {
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected network call"));

    try {
      const response = await responseFor(
        new Request(`https://site.invalid${path}`, {
          headers: { Cookie: "__Host-arctools-enrollment=private-fixture" },
        }),
      );

      const html = await response.text();
      expect(response.status).toBe(200);
      expect(Str.replace(/<[^>]*>/g, "")(html)).toContain(copy);
      expect(html).not.toContain("private-fixture");

      const bootstrapIndex = Option.getOrThrow(
        Str.indexOf("arctools-theme")(html),
      );

      // The build check covers the stylesheet, which dev injects from JavaScript.
      expect(bootstrapIndex).toBeLessThan(
        Option.getOrThrow(Str.indexOf("/src/entry.ts")(html)),
      );
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  },
);

test.each([
  "/oauth/twitch/enroll",
  "/oauth/twitch/enroll/status",
  "/oauth/twitch/callback",
  "/oauth/twitch/owner",
])("%s rejects HEAD and POST before starting enrollment", async (path) => {
  for (const method of ["HEAD", "POST"]) {
    const response = await responseFor(
      new Request(`https://site.invalid${path}`, { method }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.has("Set-Cookie")).toBe(false);
    expect(await response.text()).toBe("");
  }
});

test("status without the browser cookie returns a private 401", async () => {
  const response = await responseFor(
    new Request("https://site.invalid/oauth/twitch/enroll/status"),
  );

  expect(response.status).toBe(401);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ error: "enrollment-unavailable" });
});

test("unknown pages remain 404 and unsupported page methods are 405", async () => {
  expect(
    (await responseFor(new Request("https://site.invalid/missing"))).status,
  ).toBe(404);

  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const response = await responseFor(
      new Request("https://site.invalid/connect", { method }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, HEAD");
  }

  expect(
    await Effect.runPromise(
      enrollmentResponse(
        new Request("https://site.invalid/oauth/twitch/unknown"),
      ),
    ),
  ).toEqual(Option.none());
});

test("HEAD serves a page's headers without its body", async () => {
  const response = await responseFor(
    new Request("https://site.invalid/connect", { method: "HEAD" }),
  );

  expect(response.status).toBe(200);
  expect(await response.text()).toBe("");
});

test("the Leave route enforces POST and rejects missing Origin before loading Bot", async () => {
  for (const method of ["GET", "HEAD", "PUT", "OPTIONS"]) {
    const response = await responseFor(
      new Request("https://site.invalid/oauth/twitch/enroll/leave", { method }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }

  const response = await responseFor(
    new Request("https://site.invalid/oauth/twitch/enroll/leave", {
      method: "POST",
    }),
  );

  expect(response.status).toBe(403);
  expect(response.headers.get("cache-control")).toBe("no-store");
});
