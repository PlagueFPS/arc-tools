/* oxlint-disable effecttsgo/node-builtin-import -- The host adapter uses Node filesystem, path, or process APIs before an Effect runtime is available. */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { Array as Arr, String as Str, Option } from "effect";

const directory = new URL("../apps/website/dist/", import.meta.url);

const position = (text: string, html: string) =>
  Str.indexOf(text)(html).pipe(Option.getOrThrow);

for (const { path, copy } of [
  {
    path: "index.html",
    copy: "ARCToolsBot answers ARC Raiders questions in your Twitch chat",
  },
  {
    path: "connect.html",
    copy: "Checking the connection session in this browser.",
  },
  {
    path: "owner.html",
    copy: "Looking up the bot and its channels.",
  },
]) {
  const html = await readFile(new URL(`client/${path}`, directory), "utf8");

  if (path === "index.html") {
    const discordLink = Option.fromNullishOr(
      /<a[^>]+href="(https:\/\/discord\.com\/oauth2\/authorize\?[^" ]+)"[^>]*>[\s\S]*?Add to Discord/.exec(
        html,
      )?.[1],
    ).pipe(Option.getOrThrow);

    const install = new URL(Str.replace(/&amp;/g, "&")(discordLink));

    assert.match(install.searchParams.get("client_id") ?? "", /^[1-9][0-9]+$/);
    assert.equal(
      install.searchParams.get("scope"),
      "bot applications.commands",
    );
    assert.equal(install.searchParams.get("integration_type"), "0");
    assert.equal(install.searchParams.get("permissions"), "0");
    assert.ok(
      !Str.includes("/install/discord")(html),
      "Discord installs directly without a website endpoint",
    );
  }

  assert.ok(Str.includes(copy)(html), `${path} has public content`);
  assert.match(
    html,
    /<script type="application\/json" id="state">\{/,
    `${path} carries the state the browser hydrates`,
  );
  assert.match(
    html,
    /<script type="module"[^>]+src="\/assets\//,
    `${path} loads the browser entry`,
  );
  assert.ok(
    position("arctools-theme", html) < position('rel="stylesheet"', html),
    `${path} picks the theme before its stylesheet loads`,
  );
  assert.ok(
    !/\/oauth\/twitch\/enroll\/status|\/api\/owner/.test(html),
    `${path} contains no status request`,
  );
  assert.ok(
    !Str.includes("__Host-arctools")(html),
    `${path} contains no private cookie`,
  );
  assert.match(html, /<link[^>]+href="\/assets\/[^" ]+\.css"/);
}

const assets = new URL("client/assets/", directory);

const files = await readdir(assets);

const styles = await Promise.all(
  Arr.map(
    Arr.filter(files, (file) => !!Str.endsWith(".css")(file)),
    (file) => readFile(new URL(file, assets), "utf8"),
  ),
);

const scripts = await Promise.all(
  Arr.map(
    Arr.filter(files, (file) => !!Str.endsWith(".js")(file)),
    (file) => readFile(new URL(file, assets), "utf8"),
  ),
);

assert.ok(
  Arr.some(styles, (style) => !!Str.includes("Archivo")(style)),
  "compiled CSS includes Archivo",
);

assert.ok(
  Arr.some(styles, (style) => !!Str.includes(".bg-background")(style)),
  "compiled CSS contains Tailwind utilities",
);

assert.ok(
  Arr.some(files, (file) => !!Str.endsWith(".woff2")(file)),
  "Archivo fonts are local assets",
);

assert.ok(scripts.length > 0, "a browser entry was emitted");

for (const script of scripts) {
  assert.doesNotMatch(
    script,
    /__Host-arctools|ARC_OPERATOR_SECRET|cloudflare:workers/,
  );
}

const server = await readFile(new URL("server/index.js", directory), "utf8");

assert.doesNotMatch(
  server,
  /^import[^;]*"cloudflare:workers"/m,
  "the server entry loads the Workers runtime only when a request needs it",
);

process.stdout.write(
  `Verified three prerendered pages, hydration state, Tailwind, local fonts, and the browser/server boundary in ${fileURLToPath(directory)}\n`,
);
