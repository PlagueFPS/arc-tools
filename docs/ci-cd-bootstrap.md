# Bootstrap GitHub deployment credentials

CI tests run locally without Cloudflare credentials. This bootstrap configures cloud release and explicit preview operations. CI no longer provisions previews automatically.

Use `stacks/github.ts` to provision one Cloudflare CI token for `PlagueFPS/arc-tools` through Alchemy. The stack uses the single account selected by the `admin` profile for both bootstrap state and CI. This follows the credential bootstrap in [Alchemy tutorial part 5](https://alchemy.run/cloudflare/tutorial/part-5/). The repository pins Alchemy `2.0.0-beta.88`, Effect `4.2.2`, and Bun `1.5.0`.

Run these steps after code review. The stack creates credentials and GitHub configuration. It does not release either bot or change Discord or Twitch portal settings.

## Prepare the admin profile

If your `admin` profile already has Cloudflare and GitHub configured, use it immediately. Continue to [Set the required public input](#set-the-required-public-input).

Install the pinned dependencies from the repository root.

```bash
bun --no-env-file install --frozen-lockfile
```

Create a dedicated profile and connect its providers. The `--config` flag registers the GitHub provider from the bootstrap stack.

```bash
bunx --no-install alchemy profile create admin
bunx --no-install alchemy profile edit --config stacks/github.ts --profile admin --add Cloudflare
bunx --no-install alchemy profile edit --config stacks/github.ts --profile admin --add GitHub
```

If `admin` already exists, skip creation. To change an existing provider, replace `--add` with `--reconfigure`.

For Cloudflare, select API Token or API Key, not OAuth. Use an appropriately privileged administrator on the profile account. Cloudflare requires either API Token Provisioning capabilities or Super Administrator status to [create account-owned tokens](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/). The creator can grant only permissions they hold on that account.

On the profile account, the admin credential needs [Account API Tokens Write](https://developers.cloudflare.com/api/resources/accounts/subresources/tokens/methods/create/) and all three minted permission groups, `Workers Scripts Write`, `Secrets Store Read`, and `Secrets Store Write`. Those three Workers and Secrets Store groups also support `Cloudflare.state()` on the same account. Keep token-management authority on this operator profile. The CI token does not receive that authority.

For GitHub, select `gh-cli` with an authenticated GitHub CLI session, or enter a personal access token privately. The GitHub identity needs access to `PlagueFPS/arc-tools` and rights to manage its Actions secrets, variables, environments, and deployment branch policies. A classic token needs `repo` scope. For a fine-grained token, grant repository write permissions for [Administration](https://docs.github.com/en/rest/deployments/environments#create-or-update-an-environment), [Secrets](https://docs.github.com/en/rest/actions/secrets#create-or-update-a-repository-secret), [Variables](https://docs.github.com/en/rest/actions/variables#create-a-repository-variable), and [Environments](https://docs.github.com/en/rest/actions/secrets#create-or-update-an-environment-secret). Enter credentials in the provider prompts, never in checked-in files or command arguments.

The profile account owns the bootstrap state for stack `github`, stage `admin`. The application stack remains `arc-tools`. Both stacks use the same account state backend.

## Set the required public input

Export the existing production Discord application ID in your shell. This is the only required public input.

```bash
export DISCORD_APPLICATION_ID='<existing production Discord application ID>'
```

Bootstrap reads `DISCORD_APPLICATION_ID` as named in `.env.prod` and populates both GitHub destinations, so you need no `PROD_DISCORD_APPLICATION_ID` export.

The stack requires a 17-to-20-digit Discord application ID. It reads the account ID from the existing admin profile, so no account ID inputs are needed.

Stages do not isolate authority within the account. A repository pull request with the CI token's `Workers Scripts Write` permission can edit production Workers and the shared state backend on that account.

## Provision the credentials

Run this command from the repository root. Use `--config` for the file and `--stage` for the stage.

```bash
bunx --no-install alchemy deploy --config stacks/github.ts --profile admin --stage admin --yes
```

Expect one account-owned token, `arc-tools-ci`. Its policy grants the following groups only on `com.cloudflare.api.account.<profile-account-id>: *`.

- `Workers Scripts Write` covers [Worker upload](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/) and removal. Cloudflare also accepts it for [account subdomain lookup](https://developers.cloudflare.com/api/resources/workers/subresources/subdomains/methods/get/) and [Durable Object namespace inspection](https://developers.cloudflare.com/api/resources/durable_objects/subresources/namespaces/methods/list/).
- `Secrets Store Read` permits [inspection of the state backend's Secrets Store](https://developers.cloudflare.com/api/resources/secrets_store/subresources/stores/methods/list/).
- `Secrets Store Write` permits creation and update of state backend secrets. The [Secrets Store create endpoint](https://developers.cloudflare.com/api/resources/secrets_store/subresources/stores/subresources/secrets/methods/create/) requires it.

The permission selection comes from the pinned `Workers/WorkerProvider.ts`, `StateStore/State.ts`, `StateStore/Token.ts`, and `SecretsStore` providers under `node_modules/@alchemy.run/cloudflare/src`. The Worker provider uploads script settings and Durable Object bindings. The state provider adopts or creates its account Worker and ensures its bearer secret exists in Secrets Store. The cloud tests also list Durable Object namespaces.

These groups are the proposed minimum for this repository. Local typechecking and the API permission documentation do not prove a complete deployment succeeds. No remote bootstrap or cloud deployment was run to verify them. If an authorized run fails, inspect the failed endpoint before adding permissions. The stack grants no Account Settings groups or token-management groups to CI.

In GitHub, verify these repository names exist under **Settings > Secrets and variables > Actions**.

- Variable `CLOUDFLARE_TEST_ACCOUNT_ID` contains the profile account ID.
- Secret `CLOUDFLARE_TEST_API_TOKEN` receives the `arc-tools-ci` token directly.
- Variable `PROD_DISCORD_APPLICATION_ID` contains the production Discord application ID.

Under **Settings > Environments > prod**, verify the custom deployment branch policy allows only `main`. The bootstrap manages this branch policy. It does not automatically clear existing required reviewers, wait timers, or custom deployment protection rules.

If you choose unattended releases with merging to `main` as the approval, remove the existing approval and wait requirements in the GitHub UI.

1. Open **Settings > Environments > prod**.
2. Deselect **Required reviewers** and **Wait timer** if enabled.
3. Disable any custom deployment protection rules that require manual approval or waiting.
4. Click **Save protection rules**.

Keep these rules if you want their protections. Releases then remain subject to those requirements. GitHub documents these controls in [Managing environments for deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

Verify the environment's configuration.

- Variable `CLOUDFLARE_ACCOUNT_ID` contains the same profile account ID.
- Secret `CLOUDFLARE_API_TOKEN` receives the same `arc-tools-ci` token.
- Variable `DISCORD_APPLICATION_ID` matches repository variable `PROD_DISCORD_APPLICATION_ID`.
- Variable `ARC_ENVIRONMENT` is `production`.
- Variable `TWITCH_SENDER_KIND` is `bot`.

The environment is named `prod`. `production` is the value of `ARC_ENVIRONMENT`. The two GitHub secret names preserve the existing workflows and receive the same credential. They do not represent separate tokens. Both account variables likewise receive the same account ID. The preview cleanup workflow still uses `vars.CLOUDFLARE_TEST_ACCOUNT_ID` and `secrets.CLOUDFLARE_TEST_API_TOKEN`. Local CI tests do not use those settings. Fork pull requests do not receive repository secrets.

Alchemy passes the same redacted token value directly to both `GitHub.Secret` resources. Stack outputs contain only `accountId` and `tokenId`. Alchemy persists the token value in state because Cloudflare reveals it only at creation. Treat access to the state backend and its authentication and encryption secrets as access to the stored token.

## Enter the existing production application configuration

Preserve both working bots, their current grants, and their callback registrations. Use the existing production Discord application and bot identity. Keep staging on its existing credentials.

Enter these application credentials privately in environment `prod` through the GitHub UI, or run each command and use its hidden prompt. Do not read or upload `.env.prod`.

```bash
gh secret set TWITCH_CLIENT_SECRET --repo PlagueFPS/arc-tools --env prod
gh secret set TWITCH_SIGNING_SECRET --repo PlagueFPS/arc-tools --env prod
gh secret set DISCORD_BOT_TOKEN --repo PlagueFPS/arc-tools --env prod
gh secret set METAFORGE_API_KEY --repo PlagueFPS/arc-tools --env prod
```

`METAFORGE_API_KEY` is optional. Without it, Metaforge allows 20 requests a minute per IP address.

Set these public variables manually in environment `prod`, using the current working production values.

- `TWITCH_SENDER_LOGIN` is the dedicated production bot login.
- `TWITCH_CHANNEL_LOGINS` contains comma-separated lowercase channel logins, such as `channel_one,channel_two`. Do not enter a JSON array.
- `TWITCH_OWNER_ID` is the numeric Twitch user ID that may open the website's owner page. It is public. The page is the only way to authorize and repair Twitch, so set it before the first release.
- `TWITCH_CLIENT_ID` is the existing Twitch application client ID.
- `DISCORD_PUBLIC_KEY` is the existing production Discord application public key.
- `ARC_BOT_URL` is the exact Bot origin of the working production deployment.
- `ARC_WEBSITE_URL` is the exact HTTPS production Website origin. Nonproduction defaults to `http://localhost:3000`; production requires this setting. Register its `/oauth/twitch/callback` for both OAuth flows.

Website has the stable name `arc-tools-website-prod`. In the existing `plague.workers.dev` account, set `ARC_WEBSITE_URL` to `https://arc-tools-website-prod.plague.workers.dev` before merging the Website release. Add its Twitch OAuth callback while keeping the existing Bot callback registered. Keep the legacy `ARC_PUBLIC_URL` variable alongside `ARC_BOT_URL` until the old main workflow is no longer needed; the legacy name is not read by the new application. After the merged release is healthy and the owner page shows the bot as ready, remove the obsolete variable and callback.

Preserve the exact working `ARC_BOT_URL`. The first production deployment failed at runtime until that URL was set and the release was rerun. A blank value is not a verified production configuration. Copy the existing origin from the operator's known working configuration, and confirm that it matches the deployed stack's `url` output. Configure Website independently using `websiteUrl`. Do not derive a replacement Bot URL from an account subdomain or change the existing Bot callback to accommodate this bootstrap.

After reviewing the workflow changes and completing these inputs, use the repository's release workflow to deploy. The bootstrap itself never triggers a workflow. If Discord sync fails after a successful Worker deployment, select `operation=sync` and its exact deployed revision in Release. This repairs registration without deployment, as described in the [operator guide](operator-guide.md#repair-command-registration-without-deployment).

## Rerun or recover the bootstrap

Keep stack `github`, stage `admin`, the same profile account, and the resource IDs stable. Normal reruns update the tracked policies and GitHub configuration without creating another token per run. A rerun does not rotate a token merely because it runs again.

A crash after Cloudflare creates a token but before Alchemy persists its state can leave an orphan. Before retrying a failed creation, inspect account-owned tokens through the Cloudflare dashboard. Compare their nonsecret IDs with the recorded stack state, and revoke only the untracked duplicate. Names alone cannot distinguish duplicates. Alchemy cannot recover an orphan's one-time token value.

Keep bootstrap state intact. Destroying this stack revokes its managed token and removes its managed GitHub resources. Do not use application test-stage cleanup against the bootstrap or its shared account state backend.

## Check local changes without deploying

Run these commands from the repository root without invoking Alchemy or providers. The default `typecheck` task includes the bootstrap through `stacks/**/*.ts` in the root `tsconfig.json`.

```bash
bun --no-env-file run typecheck
bun --no-env-file node_modules/@biomejs/biome/bin/biome check stacks/github.ts tsconfig.json
```
