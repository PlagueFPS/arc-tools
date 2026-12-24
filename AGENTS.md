# ARC Tools

A Twitch and Discord bot for ARC Raiders, and its website. One Alchemy stack deploys two Cloudflare Workers: **Bot** (webhooks, commands, accounts) and **Website** (pages, OAuth). Everything is written with Effect 4.

## Where things are

| To change                                                | Go to                                                  |
| -------------------------------------------------------- | ------------------------------------------------------ |
| What a command answers                                   | `packages/commands/src/handlers/`                      |
| Which commands exist, their names and options            | `packages/commands/src/catalog.ts`                     |
| Item, trader and event data, and how it is cached        | `packages/arc-data/src/`                               |
| How a Twitch or Discord request is verified and read     | `apps/bot/src/ingress/`                                |
| How a command is run once, retried and recovered         | `apps/bot/src/tenant/`                                 |
| How a reply is formatted                                 | `apps/bot/src/presentation.ts`                         |
| Connecting, checking or leaving a channel on the website | `packages/twitch/src/account/enrollment.ts`            |
| Sending a Twitch reply                                   | `packages/twitch/src/account/dispatch.ts`              |
| Any other Twitch account behavior                        | `packages/twitch/src/account/` (start at `account.ts`) |
| How the Twitch account is stored                         | `packages/twitch/src/account/storage.ts`, `state.ts`   |
| How Workers call the Twitch account object               | `packages/twitch/src/account/rpc.ts`, `client.ts`      |
| Requests to the Twitch API                               | `packages/twitch/src/provider.ts`                      |
| Discord command registration and install links           | `packages/discord/src/`                                |
| Who may open the owner page, and what it can do          | `apps/bot/src/owner.ts`                                |
| Setup and status endpoints for the operator              | `apps/bot/src/operator/`, `scripts/ops.ts`             |
| Pages and browser behavior                               | `apps/website/` (read its `AGENTS.md` first)           |
| What Website may call on Bot                             | `packages/bot-contracts/`, `apps/bot/src/rpc.ts`       |
| What gets deployed                                       | `alchemy.run.ts`, `stacks/`, `apps/bot/src/bot.ts`     |
| Environment variables                                    | `apps/bot/src/config.ts`, `.env.example`               |

A Twitch command goes through `ingress/twitch.ts` → the channel's Tenant object → `executeCommand` → the TwitchAccount object, which sends the reply. A Discord command goes through `ingress/discord.ts` → the server's Tenant object → `executeCommand`, and the answer is the HTTP response.

`apps/bot/src/tenant/` and the Twitch account each separate the logic from its Durable Object: logic works on a state value through a small store service, and a storage module saves that state. Test logic with the in-memory fixtures, not a Durable Object.

In `packages/twitch/src/account/`, `account.ts` wires the operations together and `channels.ts` holds the rules they share, such as when a channel is ready. An operation must check ownership again after every call to Twitch, because state can change while it waits.

## Tests

- Package and app tests are in each `test/` folder, or beside the source in `apps/website`.
- `tests/cloud/` runs in **local** workerd despite its name. `bun run test:cloud` runs `foundation.test.ts`, and `bun run test:website` runs `website.test.ts`. Its other `*.test.ts` files test the fixtures.
- `scripts/*.test.ts` test the operator, preview and CI scripts.
- The root `test` script names each file from `tests/` and `scripts/`. Add a new one there or it will not run.
- Website tests need `DISCORD_APPLICATION_ID`. Without a `.env.local`, any numeric value works, such as `DISCORD_APPLICATION_ID=123456789012345678`.

## Conventions

- Packages never import from `apps/`, and neither app imports the other's source. Share through a package.
- Import another package through its `exports`, never by file path.
- Stored state outlives a deployment. When a Durable Object schema changes, give new fields a decoding default and keep old records readable.
- Pushing to `main` deploys to production once CI passes.
- [`docs/README.md`](docs/README.md) says which documents are current. Those under `docs/verification/` are mostly historical records, so check the code before relying on one.

## Verification

After any code changes, run these commands from the repository root in this order:

1. `bun run typecheck`
2. `bun run lint`
3. `bun run fmt`
4. `bun run test`

After changing a Durable Object, storage or the stack, also run `bun run test:cloud`.
