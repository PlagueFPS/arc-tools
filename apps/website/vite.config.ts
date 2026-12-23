/* oxlint-disable effecttsgo/node-builtin-import -- Vite resolves the repository's environment directory at its configuration boundary. */
import { fileURLToPath } from "node:url";

import { guildInstallUrl } from "@arctools/discord/install";
import tailwindcss from "@tailwindcss/vite";
import { Effect } from "effect";
import { plugin as htmlServer } from "effect/ui/html/HtmlServerVite";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => {
  const env = loadEnv(
    mode,
    fileURLToPath(new URL("../../", import.meta.url)),
    "DISCORD_APPLICATION_ID",
  );

  const discordInstallUrl = Effect.runSync(
    guildInstallUrl({ applicationId: env.DISCORD_APPLICATION_ID ?? "" }),
  );

  return {
    define: {
      "import.meta.env.VITE_DISCORD_INSTALL_URL":
        JSON.stringify(discordInstallUrl),
    },
    server: {
      port: 3000,
      strictPort: true,
      // Alchemy renders the template before Vite listens. Transforming its entry
      // that early registers imports with an optimizer that has not loaded its
      // cache, and the browser's requests for them then never finish.
      preTransformRequests: false,
    },
    preview: { port: 3000, strictPort: true },
    resolve: { tsconfigPaths: true },
    build: { outDir: "dist/client" },
    ssr: { external: ["cloudflare:workers"] },
    optimizeDeps: { exclude: ["cloudflare:workers"] },
    environments: {
      ssr: { build: { rolldownOptions: { external: ["cloudflare:workers"] } } },
    },
    plugins: [
      tailwindcss(),
      htmlServer({
        entry: "/src/entry.server.ts",
        serverOutDir: "dist/server",
      }),
    ],
    test: {
      projects: [
        {
          extends: true,
          test: {
            name: "browser",
            include: ["src/**/*.test.ts"],
            exclude: ["src/server/**"],
            environment: "happy-dom",
          },
        },
        {
          extends: true,
          test: {
            name: "server",
            include: ["src/server/**/*.test.ts"],
            environment: "node",
          },
        },
      ],
    },
  };
});
