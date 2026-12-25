# Twitch channel storage

[Issue #20](https://github.com/PlagueFPS/arc-tools/issues/20) removed the fixed Twitch channel ceiling. Broadcaster records are indexed, and the number of connected channels has no limit.

## Ownership

The environment `TwitchAccount` Durable Object remains the transaction owner. Broadcaster records hold configured membership, public membership, and confirmed subscription receipts. Configured and public membership retain their own login and ordering. A subscription receipt can survive membership removal as a cleanup fact.

The account retains one authoritative sender identity, app credential session, refresh lease, shared sender allowance, and provider cooldown. A send claim must inspect channel eligibility and reserve sender capacity in the same transaction. Independent channel records do not create independent global sender allowances.

Indexed records avoid a cross-object commit between broadcaster authorization and sender capacity. A Durable Object per broadcaster would require a protocol for partial failures across those owners. The current design accepts the shared object's throughput limit while removing dependence on a single membership snapshot.

## Storage

The keyed storage adapter loads every record once per activation and keeps the decoded account in memory. Each step works on a copy, writes only the records it changed in one transaction, and then replaces the memory. A failed write drops the memory, and the next step loads again. Reading the account, including its status, touches no storage and writes nothing.

A channel, tombstone, grant or finished sign-in record that cannot be read is set aside when the account loads: the account logs an error naming the record and keeps serving every other channel. The stored record is left alone until a new one replaces it, which happens when that channel connects again or, for a configured channel, when the owner repairs the bot. The shared, OAuth, send-attempt and enrollment records belong to every channel, so the account does not start without them.

No stored record grows with the number of channels, because one record that passes 120 KiB would stop every save:

- Each finished browser sign-in has its own record. The enrollment record holds only sign-ins still in progress, at most 150.
- The shared record holds the first 1,000 grants, where older releases look for them. Each later grant has its own record.
- The OAuth record holds at most 100 authorizations: one for the sender and one for each of up to 99 configured channels.

Storage parsing, key layout, transaction boundaries, and native alarm composition belong to the storage adapter. Eligibility, OAuth validation, provider calls, and dispatch outcomes belong to account domain logic. Public account and enrollment responses do not expose storage records or credentials.

## Fresh startup and reauthorization

The indexed adapter ignores the old `account:v1` snapshot. It creates an empty keyed account on first access and then retains that keyed state across reconstruction. It does not import or delete the old snapshot. There is no migration marker or bridge-release requirement.

This is an explicit reset of the old test installation. Stored sender and broadcaster grants, public memberships, subscription ownership receipts, OAuth and enrollment sessions, credentials, send attempts, revocation history, rate reservations, and pending repair work do not carry over. Existing keyed accounts keep their current state.

Environment configuration and deployment secrets still identify the sender, configured channels, and provider applications. Repair the bot on the owner page and complete sender authorization again. A configured channel can return through setup and broadcaster authorization. A public-only channel needs fresh enrollment after the sender is authorized and signed ingress is ready. The existing backend enrollment endpoints do not depend on a website.

Ignoring local state does not revoke Twitch grants or delete remote EventSub subscriptions. Setup reconciles remote subscriptions and obtains fresh confirmed ownership receipts. A remote list or create conflict cannot replace a receipt. The bot does not resume replies until its required grants and confirmed subscription are ready.

During reconciliation, setup replaces managed remote subscriptions for the current callback and sender when their local ownership receipts are absent. This is the existing repair behavior, separate from empty account initialization.

An older release can still read its old snapshot, but that snapshot does not reflect changes made in the keyed layout. There is no synchronized rollback between the two layouts.

## What still grows

Setup, status, the periodic sweep and a changed configuration walk every channel, and each step compares every channel record with what was last saved. A local measurement with fixture storage took about 30 ms for a send with 1,000 channels and about 130 ms with 5,000. The owner page lists every channel at once.

A repair creates missing subscriptions for at most two minutes, the length of its lease. If channels are left over, press **Repair** again. Channel recovery also retries them on its own.

Provider API limits and the sender's chat allowance still bound throughput. A record-size bound or active-work budget must not become another total-membership ceiling.

## Verification contract

Storage tests must cover fresh initialization, ignored old snapshots, rollback after interrupted initialization, repeated reconstruction, rejection of incomplete or malformed account-wide records, and setting aside an unreadable channel record without affecting other channels. Keyed round trips preserve independent membership sources, ordering, subscription-only receipts, and other current account facts.

Dispatch tests must inspect actual storage access: once the account is loaded, a dispatch reads nothing and writes only the shared and send-attempt records, with cached credentials, credential refresh, refresh failure, or an unauthorized send result. Existing shared-rate, ownership, revocation, replay, and deadline regressions must pass.

Run the root checks in order, then run the affected controlled-provider cloud journeys and verify resource cleanup. Controlled providers establish local policy and native storage behavior. Real Twitch authorization, EventSub delivery, grant survival, and chat replies require separate live-provider proof.

## Retained verification

After removing legacy migration, the implementation passed `bun run typecheck`, `bun run lint`, `bun run fmt`, and `bun run test`, in that order. The local suite passed 509 tests. The ordered check runner and `git diff --check` exited zero. Logs remain under `/tmp/arc-issue20/resumed-*`.

The full controlled-provider suite passed 28 tests in stage `test-tenant-b52d8014-6d1c3c3597d4`. Cleanup verified zero stage Workers, zero Durable Object namespaces, and absent stage state and output. The journal remains under `.cloud-tests/test-tenant-b52d8014-6d1c3c3597d4/`. The transcript is `/tmp/arc-issue20/remove-legacy-cloud.log`.

These results cover fresh keyed startup with the old admission ceiling. Package tests now cover more than 32 connected channels and storing 5,000. Live Twitch journeys at that size remain unverified.
