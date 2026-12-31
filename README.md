# Recall

See everything that can move money from your Stellar account, and take that
access back with one signature.

For people and small teams who have given apps, AI agents or co-signers access
to a Stellar account and no longer know what is still active.

**Live demo:** https://iyanuoluwayemi.github.io/recall/ (testnet, nothing to
install). Choose "Create with a temporary key" to start.

**Status:** work in progress for Stellar Hacks: Full Orbit. Testnet only and not
audited. The contract, scanner, demo and web app work. Signing works with
a device passkey and with the Varial (formerly Freighter) browser wallet.

## How to run

You need Node 22.18 or later, Rust with the `wasm32v1-none` target, and Stellar
CLI 30 or later.

### Web app

This needs only Node:

```bash
npm install
npm run dev
```

Open http://localhost:5173, create a practice account, and take 1 XLM as the old
trading bot. Then remove its access and try again. The practice account's keys
are kept in your browser and hold only testnet funds.

The app uses the Recall contract at
`CDFZHS5GYB6VVVM37IGCYNC5NQONHC4SHUWHSVQRCOUFWH5PDBESICMP` on testnet.

### Command-line demo

```bash
npm run build:contract
npm run demo
```

The demo takes about a minute. It creates a testnet smart account, gives two
agents and two apps access, scans it, revokes all four with one signature, and
shows an agent's next payment being refused. Its keys are throwaway and never
saved. Contract IDs and transaction hashes go to `demo-results.json`.

Scan any testnet address without signing anything:

```bash
npm run scan -- <address> [your public key]
```

## Check it on testnet

The app's Recall contract is
[`CDFZHS5GYB6VVVM37IGCYNC5NQONHC4SHUWHSVQRCOUFWH5PDBESICMP`](https://stellar.expert/explorer/testnet/contract/CDFZHS5GYB6VVVM37IGCYNC5NQONHC4SHUWHSVQRCOUFWH5PDBESICMP).
Its code hash is `0cb6a70b51d33ea11634126abcc78956293da8add9ba38521cdc147ad38f55da`,
which `npm run build:contract` reproduces.

One recorded demo run, which deploys its own copy of the same contract:

- [An old trading bot takes 1 XLM](https://stellar.expert/explorer/testnet/tx/b8c93c36493c1ab2294ca6411def7698acad67bc77e818df102a500016d88c35)
- [One signature revokes four permissions](https://stellar.expert/explorer/testnet/tx/924d05ad0e8157da18f4a480cecca8cc5cc1e66b913060e071e95f89659cbfe5)

A real Varial wallet, through the web app:

- [One wallet approval removes two token approvals](https://stellar.expert/explorer/testnet/tx/f1b720f3df0cc271b26824d2e334faf95d403602fe56f42e1a029b8bc1e58938)

The bot's next payment is refused in simulation, before it reaches the ledger,
so it has no transaction. Run the demo to see it.

## Tests

```bash
npm test
npm run typecheck
npm run build:web
cargo test
```

These two also run against testnet, with a passkey and with an ordinary account:

```bash
npm run demo -- --passkey
node scripts/check-classic.ts
```

## How it stays safe

- **It can only reduce access.** The contract has no admin and holds no funds.
- **You cannot lock yourself out.** Removing rules requires naming a permanent
  rule that survives, and the contract checks it.
- **It removes whole rules only.** A spending limit is a separate policy, so
  removing just the policy would give an agent more power.
- **It refuses hidden requests.** A fake token could ask for a transfer while
  being revoked. `assertOnlyRevokes` rejects anything except the chosen revokes
  before signing.
- **It trusts known code only.** A spending limit is shown as real only if the
  policy's code is recognised.

## Known limits

- Token approvals older than the network's history (about 7 days on the public
  testnet server) are not found automatically. Every scan says so.
- Smart accounts must run OpenZeppelin account v0.7.3 or v0.8.0.
- Classic signers are listed but cannot be removed yet.
- The batch limit of 20 has not been measured against network limits.

## Layout

- `contracts/recall`: the Rust contract
- `packages/scanner`: scanning, explanations, risk rules and the signing check
- `packages/client`: signing, sending and the practice account
- `apps/web`: the web app
- `scripts`: the demo and the command-line scan

## License

MIT. See `LICENSE`.
