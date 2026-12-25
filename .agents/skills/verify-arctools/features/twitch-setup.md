# Twitch authorization and repair

The owner authorizes the sender and broadcaster, repairs EventSub subscriptions, and checks account readiness.

## Sub-features

- `setup` resolves configured identities and returns grant links.
- `oauth` accepts each grant once for its intended identity and scopes.
- `repair` preserves enabled subscriptions and repairs revoked or unknown subscriptions across configured and public members.
- `status` reports account and channel readiness.

## How to get to it (user POV)

Open `/owner` on the Website and sign in with the Twitch account in `TWITCH_OWNER_ID`. **Repair bot** runs setup, and the page shows the status. Locally that is `http://localhost:3000/owner`. Open the returned authorization links as the intended identity.

## Driving it with the owner page and chat clients

Preconditions: a protected `.env.local`, a separate real test Twitch application, a Bot HTTPS tunnel, Website at http://localhost:3000 with its service binding, the matching portal OAuth redirect, and private provider credentials. Follow the operator guide to prepare them. The fixture-only local baseline cannot authorize Twitch.

- **Setup.** With the configured environment running under `bun run dev:local`, sign in at `/owner` and choose **Repair bot**. Open each returned grant link, approve as the requested identity, then repair again if requested.
- **Status.** Choose **Check again**. Require the intended sender and configured channels to be ready with a currently enabled subscription. Capture a redacted status record.
- **Delivery.** Send `!sell sensors` in that channel. Capture the command and exactly one threaded bot reply.
- **Repair.** In the isolated nonproduction application, repeat setup and compare the enabled subscription identity before and after. Exercise revocation repair only when that scenario is authorized, then require restored readiness and a successful command.
- **Controlled integration.** `bun run test:cloud` covers synthetic setup, internal Bot RPC grant completion, subscription observation, revocation, and dispatch. Retain its journal and successful cleanup result separately from live evidence.

Public browser onboarding has a separate [enrollment journey](twitch-enrollment.md).

## Gotchas

- Without `TWITCH_OWNER_ID`, nobody can open the owner page or finish a grant link.
- A placeholder HTTPS origin cannot receive real OAuth redirects or EventSub delivery.
- Grant links contain one-time OAuth state. Do not include them, bearer credentials, or tokens in proof artifacts.
- `/health` `status` proves only build identity, and `twitch` covers only the bot account, not channels. Confirm subscriptions with status and actual delivery.
- Grant survival after onboarding-token expiry requires a separate live observation. Synthetic grants do not prove it.
