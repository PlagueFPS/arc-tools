# Public Website and internal Bot RPC

Website owns browser HTTP so its pages, session cookie, and Twitch redirects share one public origin. Bot owns account policy and credentials behind a Cloudflare service binding. Neither worker forwards frontend requests.

## Ownership and callers

The Effect UI server entry serves `GET /oauth/twitch/enroll`, `GET /oauth/twitch/enroll/status`, and `GET /oauth/twitch/callback`. Website generates independent random browser credentials and OAuth nonces, hashes credentials before RPC, and manages the HttpOnly cookie. HTTPS retains the Secure `__Host-arctools-enrollment` cookie. Only exact `http://localhost:3000` uses `arctools-enrollment-local` without Secure. Cookie policy selects one name for both reads and writes, keeps Path=/ and SameSite=Lax, rejects other HTTP origins, and never reads the local cookie on HTTPS. It validates query cardinality, size, cookie binding, and denial input before account completion. Responses retain no-store and no-referrer headers. Begin and status have 12-second deadlines; public completion has 16 seconds. Explicit method guards return 405 for HEAD without allocating an intent.

The callback dispatches `enroll.` states to session-bound public completion. Other states use operator completion without reading enrollment cookies, retaining the operator completion HTML. Bot exposes these default Worker methods:

- `enrollmentBegin(input)` derives from `TwitchEnrollment.begin`.
- `enrollmentComplete(input)` derives from `TwitchEnrollment.complete`.
- `enrollmentStatus(session)` derives from `TwitchEnrollment.status`.
- `completeOperatorOAuth({ state, code })` derives from `TwitchAccount.completeOAuth` with `operator` omitted. Bot computes the operator secret digest internally.

- `answerChat(question)` runs one read-only command for the home page's chat, with no Tenant or stored receipt.
- `suggestNames(lookup)` returns names that finish a command, from the source Discord autocomplete uses.

Bot schema-decodes every RPC input and resolves its existing account or enrollment client per invocation. Durable Object references remain deferred until the invocation's runtime context exists. The service binding authorizes Website as a caller; account policy still validates sessions, nonces, replay, grants, capacity, and readiness.

`@arctools/bot-contracts` owns the shared Effect RPC signatures and origin policy. Neither application imports the other's source, including through Website's ambient environment declaration. Website lazily loads `cloudflare:workers` inside its binding accessor and uses `makeRpcStub<BotOperations>` from `@alchemy.run/cloudflare/Bridge` to call the binding directly as Effects. The stub decodes RPC envelopes and revives `AccountError` for the existing HTTP policy. There is no Promise client or per-method wrapper. Missing runtime bindings produce private 503 responses.

Alchemy's `Cloudflare.Workers.bindWorker` registers a binding during an Effect Worker's initialization and returns this same Effect stub. Effect UI's Vite plugin generates the Worker entry without that initialization context. Website therefore declares the binding with `env` in the stack and consumes it through the public `makeRpcStub` helper; it does not construct a fake Worker context or wrap the generated entry.

Bot HTTP retains health, signed Twitch and Discord ingress, and bearer-plus-stage operator setup and status. Browser enrollment and OAuth callback paths return 404 on Bot. CLI operations continue targeting Bot.

The `Connection` component checks status with a Command issued from `init`. Commands from `init` run in the browser after hydration, never during rendering, so prerendered pages contain no session data. The request uses same-origin credentials and no-store caching. A manual refresh keeps the last known status, a transient failure retains it, and a 401 clears it. Leaving Connect unmounts the component and interrupts its request. Returning checks again from the loading state. `CheckEnrollment` replaces a request that is already running, so a superseded reply cannot arrive.

`/` and `/connect` are prerendered without querying private sessions or importing the Cloudflare runtime. `bun run dev:local` runs Website in workerd through Alchemy with its Bot binding, so the complete OAuth journey works there. Standalone `dev:web` runs in Node without the binding: a missing session returns 401, and operations that need Bot return a private 503. Vite's external declarations keep the lazy Cloudflare import out of Node resolution.

Effect UI ships inside `effect`, so the framework, its Vite plugin, and its test modules share the workspace's Effect version. `HtmlServerVite` generates the server handler and prerenders the public paths. Website uses `Cloudflare.Website.EffectUI` with no custom Worker entry. The stack sets `htmlHandling` to `none` in development, where `index.html` is the empty template and `/` must reach the Worker. The Vite configuration disables `preTransformRequests` because Alchemy renders the template before Vite's dependency optimizer has loaded its cache.

The enrollment endpoints are `HttpRouter` routes beside the page routes and return complete responses before any page renders. They are browser workflow adapters, not a general JSON API. Explicit guards reject HEAD before any enrollment action, and page paths reject methods other than GET and HEAD with 405.

`GET /chat/answer` and `GET /chat/names` let visitors try the bot on the home page. They need no session, reject other sites and methods, and return 429 once a visitor exceeds the `CHAT_LIMIT` rate limit of 60 requests a minute. Cloudflare counts that limit per location, so it is a brake and not an exact quota.

Run `bun run --cwd apps/website build` followed by `bun run --cwd apps/website verify:build` to verify the generated documents and browser assets. Story, Scene, server-route, and account-domain tests cover different boundaries.

## Origins and resources

Website uses the stable Worker name `arc-tools-website-${stage}`. Its production URL can be configured before the first deployment instead of depending on a generated resource suffix.

`ARC_BOT_URL` identifies Bot's webhook and operator origin. `ARC_WEBSITE_URL` independently identifies Website's OAuth origin for both flows. Account runtime configuration names these `webhookOrigin` and `oauthOrigin`; both contribute to its revision. The provider uses the Website callback for authorization links and token exchange.

Deployed Bot configuration remains pinned to Bot's actual self URL and requires HTTPS. Nonproduction Website OAuth defaults to `http://localhost:3000`, the sole HTTP exception; HTTPS overrides remain supported. Production requires an explicit HTTPS `ARC_WEBSITE_URL` matching Website's host-scoped `Cloudflare.Worker.URL` binding. The handler validates that production agreement lazily. Origin values cannot contain credentials, paths, queries, or fragments. Bot never derives a URL from the Website resource.

Vite dev/preview and Alchemy's Website dev listener use strict port 3000 without an explicit host override. `bun run --cwd apps/website preview` runs `vite preview` against `dist/client` in multipage mode. The connection page is built as `connect.html`; both preview and Cloudflare serve it at `/connect`. Unknown preview paths return 404. Preview serves static files and does not run enrollment handlers. Only Bot needs a local HTTPS tunnel because EventSub calls Bot from Twitch's servers. OAuth redirects the user's browser to localhost, where Website must be running. Register `http://localhost:3000/oauth/twitch/callback` for local development. Changing either origin changes the account revision and requires renewed authorization.

Deployed staging also defaults to localhost OAuth. A browser user needs a Website instance on their own computer connected to the intended Bot; the deployed staging page does not create that instance. An explicit staging HTTPS Website override supports remote browser onboarding. Standalone `dev:web` has no service binding and cannot complete enrollment by itself.

Non-test stacks instantiate Website after the synthetic-stage early returns. Outputs retain `url` for Bot and add `websiteUrl`. Synthetic stages instantiate no Website, retain their existing resource counts and outputs, and use Bot's origin as a fake OAuth redirect. Their controlled fixture completes grants through internal Bot RPC, not a compatibility HTTP callback.

## Chosen callback design

Keeping operator callbacks on Bot would require flow-specific redirect URIs and token exchange configuration. A single Website callback keeps browser ownership together and preserves one provider redirect URI. Named entrypoints, custom SSR wrappers, a shared secret, and frontend proxies add mechanisms the existing default Worker RPC and native routes do not need.

The raw HTTP journey tests combine Website handlers, real account operations and storage adapter, and signed Bot EventSub ingress. They establish browser binding and readiness policy, not native Cloudflare scheduling or live Twitch grants. Standard and Alchemy-injected builds validate the framework output. Native workerd binding tests establish transport behavior independently of authenticated Alchemy development.
