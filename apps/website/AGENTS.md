# Website development

The website uses Effect UI (`effect/ui`), Tailwind CSS, and locally served Fontsource Archivo. Read `DESIGN.md` before changing how anything looks. Effect UI ships inside `effect` and is experimental, so an Effect upgrade can change its APIs. The installed package is authoritative: read `node_modules/effect/ai-docs/src/90_ui` for examples and `node_modules/effect/src/ui` for source before changing the application.

`App.ts` owns the shell component, routing, and the 404 page. `routes.ts` defines the routes. Each feature directory holds its messages, Commands, component, and view:

- `landing/` is the home page, including the command dial, the chat, the command reference, setup and questions. `chat.ts` holds the example chat's rules, `chatPanel.ts` its view and `samples.ts` its saved bot answers.
- `connection/` is the enrollment status page.
- `owner/` is the private page for the bot's owner.
- `theme/` is the theme switcher and the inline script that applies a stored theme before first paint.

`entry.ts` hydrates the page. `entry.server.ts` combines the page renderer with the enrollment routes in `server/`. `view/` and `components/ui/` hold shared markup. Build interactive parts from `effect/ui/kit` and style them here. Browser effects belong in `Command.Service` implementations, provided to components with `Component.provide`; views stay pure. Render command examples from `@arctools/commands/catalog`; do not copy the catalog into website source. `src/styles.css` owns Tailwind tokens and resets. Apply component styling with utility classes, except the horizon, whose geometry lives there.

Mark a link with `rel="external"` (`nativeNavigation` in `view/shared.ts`) when the browser must handle it. The client router matches every path, so `/oauth/twitch/enroll` needs a full navigation. In-page `#` links need it so keyboard focus moves to the target.

Status is browser state. A Command issued from `init` runs after hydration, never during rendering. Refresh is manual, with no polling. Unmounting interrupts the request. A 401 clears the previous channel; other refresh failures keep the last known status. Browser code imports only `@arctools/twitch/enrollment`, never its server barrel.

Discord installation is a direct Discord authorization link, baked into both HTML and JavaScript as `VITE_DISCORD_INSTALL_URL`. It uses the environment's `DISCORD_APPLICATION_ID` through the shared `guildInstallUrl` builder. Vite reads the repository root environment files for standalone development and builds; copy `.env.local` when creating a worktree. The Website stack supplies the same public value through Alchemy's build environment so deployment memoization includes it. CI supplies a synthetic application ID.

Website is one public Worker declared with `Cloudflare.Website.EffectUI`. It owns OAuth and enrollment HTTP and calls Bot over a typed private service binding. `server/enrollment.ts` holds cookie, query, deadline, and response policy. `server/bot.ts` imports `cloudflare:workers` lazily. Bot retains secrets, account policy, and storage. Use `@arctools/bot-contracts` for RPC signatures and origin policy. Never import another application's source or derive runtime types through the deployment stack. Do not add a custom `main` or a second Worker.

The home page's chat is a scripted example. It never calls Bot or the game API.

`server/owner.ts` serves the owner page. Anyone may sign in with Twitch; Bot signs who they are into a one-hour session and compares it with `TWITCH_OWNER_ID` on every request. Never decide ownership in the browser or in Website. The sign-in shares the enrollment callback URL, and its `state` starts with `owner.`. `server/cookies.ts` has the cookie and same-origin rules both use.

HTTPS uses the Secure HttpOnly `__Host-arctools-enrollment` cookie. Exact `http://localhost:3000` uses a separate local HttpOnly cookie without Secure. Neither policy reads the other cookie. HEAD must return 405 without creating an enrollment intent.

`entry.server.ts` prerenders `/`, `/connect` and `/owner` without session data. Unknown pages return 404.

`bun run dev:local` runs Website in workerd with its Bot binding and supports the full OAuth journey. `bun run dev:web` serves the pages alone at http://localhost:3000; without the binding, a missing cookie returns 401 and other enrollment operations return a private 503. `bun run --cwd apps/website preview` serves the built files only. Do not run `dev:web` and `dev:local` together: they share a port and Vite's dependency cache. Keep `ARC_BOT_URL` as the HTTPS webhook origin and `ARC_WEBSITE_URL` as the OAuth origin. Leave existing user Bot and tunnel processes alone.

Use Story tests for transitions and Commands, Scene tests for accessible UI behavior, Play tests for anything that goes through a kit component, because a Scene does not run child components, and Node tests for server routes. Do not mock framework modules. After a production build, run `bun run --cwd apps/website verify:build` to inspect the prerendered HTML, Tailwind, fonts, and the browser/server boundary.

After code changes, run the repository root checks in order:

1. `bun run typecheck`
2. `bun run lint`
3. `bun run fmt`
4. `bun run test`
