# The Actuary

The Actuary is an agent that quotes survival odds for new Solana pools. Every hour it forecasts, for each new pool it has sampled, the probability that the pool is still trading 24 hours and 72 hours after launch. It writes a hash of every forecast to Solana devnet before any outcome exists, resolves each batch at 24 h and 72 h, and publishes the resulting calibration.

Powered by [CoinGecko API](https://www.coingecko.com/en/api/). Pool pages link to [GeckoTerminal](https://www.geckoterminal.com/).

Entry in the CoinGecko "Long Tail: AI Agents" hackathon on Superteam Earn.

- **Live site:** <https://actuary-site-production.up.railway.app/> (Railway; the record is refreshed after every hourly batch)
- **Source:** <https://github.com/ss251/the-actuary>

![Scoreboard: track record at 24 hours](docs/scoreboard.jpg)

## Who it is for

- People and agents that want a stated, scored prior on whether a freshly launched Solana pool will still have trades a day or three days later.
- Reviewers who want to check the record rather than trust it: every forecast is in a public file, every hourly batch has a hash on Solana, and a Verify button (browser) and `npm run verify` (command line) recompute the hashes, the forecasts and the scores.

It is not trading advice. A "still trading" outcome means one trade in the hour before the check, and one automated trade is enough.

## The live record

The numbers below are read from `site/data/summary.json` as exported on 14 Dec 2026 at 02:05 UTC, and from the agent's SQLite database at about 02:50 UTC the same day. They are a snapshot at time of writing, and they grow every hour.

| Item | Value | Source |
| --- | --- | --- |
| Hourly batches committed on devnet | 276 (batch 0 on 2 Dec 2026 14:59 UTC, batch 275 on 14 Dec 2026 02:05 UTC) | `summary.json` `batches`, `last_batch` |
| Forecasts sealed | 53,995 | `summary.json` `forecasts` |
| Pools tracked | 54,967 (32,583 sampled at launch, 22,384 sampled at about one hour old) | `summary.json` `pools` |
| Batches resolved on chain at 24 h / 72 h | 251 / 203 | `resolutions` table, rows with a transaction signature |
| Scored forecasts at 24 h | 48,900, of which 3,919 were still trading | `summary.json` `brier.24` |
| Scored forecasts at 72 h | 39,860, of which 569 were still trading | `summary.json` `brier.72` |
| Brier score at 24 h (lower is better) | 0.0709 for the model, 0.0780 for a constant 1.5% forecast | `summary.json` `brier.24` |
| Brier score at 72 h | 0.0136 for the model, 0.0141 for a constant 0.65% forecast | `summary.json` `brier.72` |

**One stop.** Everything ran without a gap from 2 Dec until 14 Dec, when the services were stopped on purpose for about 70 minutes: the collector from 12:28 to 13:37 UTC (69 minutes) and the hourly agent between its 12:05 run and a late run at 13:37, so the batch that belongs to 13:05 was committed 32 minutes late as No. 286, with 99 forecasts against about 200 in a normal hour. Pools that reached one hour of age during the stop were not snapshotted in time, so they have no forecast; pools created during the stop were not sampled at launch. The four outcome resolves that fell due in that hour (batches 261 and 262 at 24 h, 213 and 214 at 72 h) were posted at 13:37 with every pool resolved, but their checks were taken up to 83 minutes after the nominal time (the `lateSec` field in `data/collector.log`, which is not in git). The table above is a snapshot from before the stop.

The scoreboard counts only batches committed after the program's last deploy, whose every forecast names its pool's mainnet creation transaction, and which were committed before their first 24-hour window opened. 272 of the 276 batches meet that rule (`site/data/ledger.json`, `launch_proofs` and `committed_in_time`). Pools that could not be checked in time are marked unresolved and left out of the score (4 at 24 h and 2 at 72 h in the database).

The 24-hour calibration, from the same export. "Mean forecast" is the average sealed probability in the band, and "observed" is the share that were still trading:

| Forecast band | Pools | Mean forecast | Observed |
| --- | --- | --- | --- |
| 0.5-1% | 17,913 | 0.58% | 1.21% |
| 1-2% | 8,890 | 1.44% | 6.52% |
| 2-5% | 11,054 | 3.92% | 10.93% |
| 5-10% | 3,236 | 8.09% | 10.54% |
| 10-20% | 3,817 | 13.88% | 16.66% |
| 20-35% | 3,990 | 25.72% | 23.51% |

Read it plainly: in every band below 20% the live observed rate is above the forecast, in some bands by a factor of three to five. See [Limits and honesty](#limits-and-honesty).

On-chain addresses (Solana devnet):

- Program: [`DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob`](https://explorer.solana.com/address/DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob?cluster=devnet)
- Ledger (a PDA of the program, seeded by the authority): [`r71NkzWNp68nKF1YCt5ja4WoHcub9tgmhqmsYy7QYUj`](https://explorer.solana.com/address/r71NkzWNp68nKF1YCt5ja4WoHcub9tgmhqmsYy7QYUj?cluster=devnet)
- Authority that signs commits and resolutions: [`Enj5TKcvWtuSX4vaQTjqJT36JAv7UFBmVJjyf2Sc4S7r`](https://explorer.solana.com/address/Enj5TKcvWtuSX4vaQTjqJT36JAv7UFBmVJjyf2Sc4S7r?cluster=devnet)
- Program upgrade authority: none. The program was frozen on 14 Dec 2026 (19:09 IST, 13:39 UTC) in [this transaction](https://explorer.solana.com/tx/3ocya69fkneB9hokA8DMcxzo7C3a85yJ7zQmfeWiJ9qfVvHo8A2SCGyw5dqcKZVU7tvimjUeYzgoiaLunmT3eZbj?cluster=devnet), and its data account now holds no upgrade authority, so the program can no longer be changed. Its last deploy is slot 528,729,798.
- Model `actuary-v0` registered in [this transaction](https://explorer.solana.com/tx/SAxDgrFCBaLKkfYnefZUuS49woMxpmyz5aHqvdYLdy42U5qAzGJA2yasSRNbTchiZFaLUJTfAPzW7NN4AjcuQBw?cluster=devnet), model hash `8744be4161ce13263059d94cb2bdb35c21b9001c2f9525e62e7d5ff9afb4e7f6`.
- A batch sealed on 14 Dec 2026 (No. 286, 13:37 UTC): [seal transaction](https://explorer.solana.com/tx/3XgM5stMh5kwCcGp9cuVzc5hytWGGkc5rRTg8poy8nv98GEsx9gRrqux4z4ryUhqq1sF4k9c7qJYW8RoLDjN27Nq?cluster=devnet).

![Verify result for bill No. 200](docs/verify-result.jpg)

The screenshot above is a Verify run in a browser on 14 Dec 2026, after the freeze, for bill No. 200: 26 checks passed and 1 note. The note says the program can no longer be upgraded.

## How it works

```mermaid
flowchart LR
  CG["CoinGecko API<br/>onchain endpoints"] --> COL["collector<br/>src/collector.ts"]
  COL --> DB[("SQLite<br/>data/actuary.db")]
  SOL["Solana mainnet RPC"] --> CRE["creations<br/>src/creations.ts"]
  CRE --> DB
  DB --> AG["agent tick, hourly<br/>src/agent.ts"]
  AG --> MK["Merkle root of the<br/>forecast leaves"]
  MK --> PRG["Anchor program on devnet<br/>commit_batch"]
  PRG --> RES["resolve at 24 h and 72 h<br/>outcome leaves, Merkle root"]
  DB --> RES
  RES --> PRG2["Anchor program on devnet<br/>resolve_batch"]
  PRG2 --> EXP["export<br/>scripts/export-public.ts"]
  DB --> EXP
  EXP --> SITE["static site + site/data/*.json"]
  SITE --> VER["in-browser Verify<br/>site/actuary-verify.js"]
  VER --> RPC["devnet RPC + mainnet RPC"]
```

1. **Collector** (`src/collector.ts`, runs continuously). Every 20 minutes it takes two samples of new Solana pools from CoinGecko: the newest pools at launch (pages 1 and 2 of `new_pools`), and pools 60 to 72 minutes old that traded in the prior 30 minutes (10 pages of `new_pools` around the page that holds pools of that age). At 1, 6, 24, 48 and 72 hours after each pool's creation it takes a snapshot of the pool (`config.checkpoints` in `src/config.ts`).
2. **Creation lookup** (`src/creations.ts`, every 5 minutes). For each pool about to be forecast it finds the pool's creation transaction on Solana mainnet and its block time. A pool is forecast only if that time is within 5 minutes of CoinGecko's listing time and under 22 hours old.
3. **Agent tick** (`src/agent.ts tick`, hourly at :05). In order: register the model on chain if needed; resolve batches whose horizon has passed; forecast every pool that has a one-hour snapshot (no more than 15 minutes late) and a verified creation; commit the new forecasts as one batch.
4. **Forecast.** `actuary-v0` is a logistic regression on seven inputs (`src/model.ts`): whether the pool traded in the last 5, 15 and 30 minutes of its first hour, and three steps of USD volume ($1,000, $10,000, $100,000). The 72-hour probability is capped at the 24-hour one.
5. **Merkle root.** Each forecast becomes a canonical JSON leaf (pool, mint, DEX, creation signature and time, snapshot time, inputs, both probabilities, model hash). Leaves hash as `sha256(0x00 || canonical JSON)`, inner nodes as `sha256(0x01 || sorted pair)` (`src/merkle.ts`). Only the root, the count and the time window go on chain.
6. **Commit.** `commit_batch` stores the root, the model hash, the count, the window, and the cluster's clock time and slot in a Batch account.
7. **Resolve.** After 24 h and 72 h from the commit the agent labels each forecast `alive`, `dead` or `unresolved`, builds a Merkle root over the outcome leaves, and calls `resolve_batch` with the root, counts and the Brier score. A pool is alive if CoinGecko shows at least one trade in the hour before the check; for a pump.fun pool that has migrated, trades in its destination pool count.
8. **Export** (`scripts/export-public.ts`, after each agent run). Writes batches, leaves, outcomes, models, calibration bins and a search index as JSON under `site/data/`.
9. **Site and Verify** (`site/`, plain HTML and JavaScript, no build step, served by `scripts/serve.ts`). The Verify button recomputes everything in the browser and reads the accounts and transactions from a Solana RPC. See [How Solana is used](#how-solana-is-used).

![Method page](docs/method.jpg)

## How CoinGecko API is used

All calls go to `https://pro-api.coingecko.com/api/v3` with the key in the `x-cg-pro-api-key` header (`src/cg.ts`). Calls are spaced at least 150 ms apart, retried with backoff on 429 and 5xx responses, and every call is logged in the `api_calls` table. The collector keeps to a soft budget of 4,500 and a hard budget of 6,000 calls a day (`src/config.ts`). Daily totals from `api_calls` for 2 to 13 Dec 2026 ran from 2,704 to 4,579.

Endpoints the running system calls, all under `/onchain/networks/solana/` (the network is `solana`):

| Endpoint | Where | What it feeds | Calls so far |
| --- | --- | --- | --- |
| `new_pools?page=1,2&include=base_token,quote_token,dex` | `collector.ts` `discover` | Pools at launch: address, token mint, DEX, creation time. | 1,655 |
| `new_pools?page=N&include=base_token,quote_token,dex` (10 pages, N chosen so the pages hold pools about 61 minutes old) | `collector.ts` `scanActive` | Pools 60 to 72 minutes old that traded in the last 30 minutes. | 9,205 |
| `pools/multi/{up to 50 addresses}` | `collector.ts` | The one-hour snapshot (trade counts for 5, 15 and 30 minutes and USD volume), which are the model inputs; and the 24 h and 72 h snapshots (`transactions.h1`), which decide the outcome. Also read at 6 h and 48 h. | 5,626 |
| `pools/multi/{destination pool addresses}` | `collector.ts`, labelled `dest_multi` | Trades in the destination pool of a migrated launchpad pool, which count toward the outcome. | 4,166 |
| `tokens/multi/{up to 50 mints}` | `collector.ts` | Token data stored with each snapshot. Not read by the forecast or the outcome code in this repository. | 5,617 |
| `tokens/{mint}/info` | `collector.ts` | Token info stored at the one-hour snapshot for a hash-selected half of the pools that traded in the last 30 minutes. Not read by the forecast or the outcome code in this repository. | 13,443 |

Counts are the rows in `api_calls` for those endpoints from 2 Dec to 14 Dec 2026 (about 02:50 UTC). Of 41,453 logged calls, 15 returned a status other than 200, none of them 429.

One-off scripts used to fit `actuary-v0` on 2 Dec 2026 (`npm run backfill`, `scripts/backfill-baserates.ts` and `scripts/backfill-dest.ts`) call, besides the first three endpoints above:

- `/onchain/pools/megafilter?networks=solana&pool_created_hour_min=72&pool_created_hour_max=73&sort=pool_created_at_desc&include=dex` (31 calls), to find pools about 72 hours old.
- `/onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&before_timestamp=...&limit=70&currency=usd` (1,620 calls), to rebuild each training pool's first-hour inputs.
- `new_pools` and `pools/multi` calls for the same backfill (55 and 35).

`src/agent.ts` and `src/creations.ts` make no CoinGecko calls: the agent reads the SQLite snapshots the collector stored, and the creation lookup reads Solana mainnet RPC. The site links each forecast to its pool page on GeckoTerminal.

## How Solana is used

The program is in `program/programs/actuary/src/lib.rs` (Anchor 1.2.2, Rust 1.89, `program/rust-toolchain.toml`), declared id `DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob`. It has four instructions:

| Instruction | What it does |
| --- | --- |
| `init_ledger` | Creates the Ledger PDA (seeds `"ledger"`, authority) with a batch counter and a model counter. |
| `register_model(model_hash, label)` | Creates a Model PDA (seeds `"model"`, ledger, hash), so a batch can only name a registered model. |
| `commit_batch(root, count, window_start, window_end)` | Creates a Batch PDA (seeds `"batch"`, ledger, batch number). Refuses an empty batch and any window that ends in the future. Stores the root, the model hash, the count, the window, and the cluster's `unix_timestamp` and slot. |
| `resolve_batch(horizon_hours, outcomes_root, resolved, survived, brier_e6)` | Accepts a 24 h or 72 h horizon once that long has passed since `committed_at` (counted from the commit, not from the caller's window), once per horizon. Checks `survived <= resolved <= count` and `brier_e6 <= 1,000,000`. |

Every instruction needs the ledger's authority as signer. Ledger and batch accounts are created by the program; the client in `src/chain.ts` is a hand-written raw-instruction client (no IDL at runtime) that decodes the same accounts. Tests are in `program/tests/actuary.ts`.

What the browser Verify box checks (`site/actuary-verify.js`, `verifyBatch` and `verifyRecord`), against a devnet RPC the reader can change, plus mainnet RPC reads for launch times:

- The program id, authority and ledger address are pinned in the file and not read from the data being checked.
- Every leaf is canonical JSON, the leaves hash to the published root, no pool appears twice in a batch.
- The Batch account at the address derived from the ledger and batch number exists, belongs to the ledger, and holds the same root and count; the seal transaction carries the same root, count and window.
- The program has not been redeployed since the batch was committed. Verify reads the program's data account and reports its upgrade authority, or the lack of one, as a note.
- The model file hashes to the on-chain model hash, every leaf names it, and every forecast follows from its inputs under that model.
- Launch times match the block time of the pool's creation transaction on mainnet (20 random pools per bill in the browser; all of them with `npm run verify`).
- The batch was committed before any of its 24-hour outcome windows opened.
- Outcome records are canonical, hash to the on-chain outcomes root, hold one record per forecast, and reproduce the on-chain counts and Brier score; checks were made at least 24 h or 72 h after launch.
- On the whole-record run: the ledger account belongs to the program and pinned authority, nothing is published beyond the ledger's batch count, each pool has one forecast in the whole ledger, and the scoreboard follows from the batches that pass.

## Run it

### Prerequisites

- Node.js 24 or newer (`package.json` `engines`; the scripts use `node:sqlite` and run `.ts` files directly). Checked with v24.23.0.
- A CoinGecko API key with access to the onchain endpoints, for the collector only. The code targets `pro-api.coingecko.com` and sends the key as `x-cg-pro-api-key`; other key types were not tried.
- For the agent: a Solana devnet keypair with some devnet SOL. The public RPC's `requestAirdrop` answered `410 The RPC faucet is closed on this cluster` on 14 Dec 2026, so fund the address at <https://faucet.solana.com>.
- Only for building the program: Rust, the Solana CLI and Anchor 1.2.2.

### Setup

```bash
git clone <this repository> actuary && cd actuary
npm ci
cp .env.example .env.local        # then put your key in COINGECKO_API_KEY
set -a; . ./.env.local; set +a    # the npm scripts do not read .env files themselves
```

Scripts (each `npm run` name maps to a file in `package.json`):

| Command | What it does | Needs |
| --- | --- | --- |
| `npm run collector` | Runs the collector until stopped. Creates `data/actuary.db`. | `COINGECKO_API_KEY` |
| `npm run status` | Prints pool, snapshot and API-call counts as JSON. | an existing database |
| `npm run creations` | Looks up creation transactions for pools that have a one-hour snapshot. | mainnet RPC |
| `npm run agent` | One agent tick: register model, resolve, forecast, commit. | a funded keypair at `keys/authority.json` |
| `npm run export` | Writes `site/data/`. | devnet RPC (reads the program account) |
| `npm run site` | Serves `site/` on `http://127.0.0.1:8787/`. | `site/data/` from an export |
| `npm run verify -- 200 --data <site URL>/data/ --launches 2` | Checks one bill (or `all`) against devnet and mainnet. | devnet RPC; mainnet RPC for `--launches` |
| `npm run backfill -- [n24 n72]` | One-off sampling of pools aged 24 h and 72 h from CoinGecko, defaults 1000 and 600, with first-hour OHLCV. Fills the `backfill` table. | `COINGECKO_API_KEY` |
| `npm run fit` | Fits the model from the `backfill` table and writes `models/<name>.json` and `models/<name>.report.json`. | a database with a backfill |

Make a keypair (the file is git-ignored under `keys/`):

```bash
mkdir -p keys && node -e '
import("@solana/web3.js").then(({ Keypair }) => {
  const kp = Keypair.generate();
  require("fs").writeFileSync("keys/authority.json", JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log("fund this address:", kp.publicKey.toBase58());
});'
```

Two things are fixed in code and have to change if you run your own record: the program id and authority public key in `src/config.ts`, and the `PINNED` program, authority and ledger in `site/actuary-verify.js`. Without that, `src/chain.ts` talks to the deployed program with your own authority, which creates a separate ledger, and the Verify code still checks the original ledger.

To run it as services, `ops/` holds systemd units: the collector (always on), creations (timer, every 5 minutes), the agent (timer, hourly at :05, followed by an export and a push to the hosted site) and the site.

### Hosting

The collector, agent and database run on one machine that accepts no inbound connections. The public site is a separate, stateless host (`scripts/host.ts`, `Dockerfile`, `railway.json`) that serves `site/` and the exported record under `/data/`. After each hourly export the agent's unit runs `scripts/push-public.ts`, which uploads the files that changed over HTTPS to the host's token-protected `/_sync/` endpoints (set `ACTUARY_SYNC_TOKEN` on both sides; the host has no sync endpoints without it). The record is public; the token only decides who may replace it. `npm test` covers the host and the push script.

### What was checked by running it

On 14 Dec 2026, in a fresh `git clone` of this branch, with Node v24.23.0:

| Step | Result |
| --- | --- |
| `npm ci` | Installed. |
| `npm run collector` with no key | Stops with `COINGECKO_API_KEY is not set`. |
| `npm run collector` with a dummy key | Starts, creates the database, and logs `new_pools 401 ... API Key Missing` for discovery and scan. A working key was not used, so a real collection run was not repeated in the clone. |
| `npm run status` after that | Prints the report with zero pools. |
| `npm run agent` with no keypair | Fails with `ENOENT ... keys/authority.json`. |
| `npm run agent init` with an unfunded keypair | Setup fails with `This account may not be used to pay transaction fees`; the other stages log no forecasts and nothing to commit. A funded devnet run was not repeated in the clone because the faucet step could not be done from the command line. |
| `npm run export` with an empty database | Runs against devnet and prints zero models and batches. |
| `npm run verify -- 200 --data http://127.0.0.1:8787/data/ --launches 2` | All 26 checks pass, 1 note (the program can no longer be upgraded). |
| `.env.example` copied to `.env.local`, loaded with `set -a; . ./.env.local; set +a` | The collector reads the key and starts; no `ACTUARY_*` variable is set, so defaults apply. |
| `anchor build` in `program/` | Produces `target/deploy/actuary.so` (179,040 bytes). It warns that the generated program keypair does not match the id in the source; that keypair is not used. |
| `bash program/run-tests.sh` | 6 passing against a local validator. |

The browser Verify run shown above was driven in headless Chrome against the running site.

`program/run-smoke.sh` (and `scripts/chain-smoke.ts`) is out of date: its checks up to "future window refused" pass on a local validator, then it stops at the 24-hour resolution with `TooEarly`, because it commits a backdated window and the program now counts horizons from the commit. Use `program/run-tests.sh` instead.

## Built during the hackathon

Everything in this repository was written from 2 Dec 2026. The git history has 27 commits, the first at 2 Dec 2026 14:22 UTC and the last before this documentation at 3 Dec 2026 14:44 UTC, and there is nothing earlier. By date:

- 2 Dec: the collector with its SQLite store and call log; the Anchor program, its tests and the devnet deployment; the hourly agent; the fitted model `actuary-v0` (registered on chain at 14:59 UTC); the batch export; the browser and command-line verifier and the first static scoreboard; launch-time proofs from mainnet creation transactions; outcome leaves for every forecast.
- 3 Dec: the site redesigned as one numbered bill per hourly batch, with self-hosted fonts, a status line for Verify and phone layouts.

The runtime record (the database and `site/data/`) is not in git; it has been produced by the services since 2 Dec 2026, with the one stop on 14 Dec described above. The repository includes three fonts under the SIL OFL (`site/fonts/`) and depends on `@solana/web3.js` and, for the program, Anchor.

## Limits and honesty

- **Devnet only.** The seals are on Solana devnet, a test cluster with no promise of keeping its history. They show the order of events, not money at risk.
- **Not trustless.** The program has had no upgrade authority since 14 Dec 2026 ([freeze transaction](https://explorer.solana.com/tx/3ocya69fkneB9hokA8DMcxzo7C3a85yJ7zQmfeWiJ9qfVvHo8A2SCGyw5dqcKZVU7tvimjUeYzgoiaLunmT3eZbj?cluster=devnet)), so its code cannot change, but the record still rests on one operator key and on CoinGecko (next bullet). Before the freeze the program was upgradeable by a separate key, so Verify fails any batch committed before the latest deploy, which is why the scoreboard starts from the last deploy slot (528,729,798). Batches 0 to 3 are not scored: batches 0 to 2 carry no creation-transaction proofs (0 and 1 were also sealed before the last deploy), and batch 3 was committed after a 24-hour window had already opened.
- **One operator.** The authority key both commits forecasts and posts outcomes. The program checks the horizon and the counts; it does not check the outcomes. Nothing on chain forces every forecast to be committed, and the outcomes follow CoinGecko's trade counts at the time of the check.
- **Simple model.** `actuary-v0` is a ridge logistic regression with seven inputs, fitted on 2 Dec 2026 to 1,002 Solana pools aged 24.0 to 24.6 hours, 15 of which were still trading (3 only through migration). Its cross-validated Brier score on that sample was 0.01393 against 0.01475 for the base rate, and its cross-validated AUC was 0.89. The 72-hour model reuses the 24-hour weights with a shifted intercept, fitted on 618 pools of which 4 were still trading, and has no held-out score. Training figures are in `models/actuary-v0.json` and `models/actuary-v0.report.json`.
- **The live record does not match the training sample.** The live rate of pools still trading is 8.0% at 24 h (3,919 of 48,900) and 1.4% at 72 h (569 of 39,860); the training samples had 1.5% and 0.65%. The model's Brier score beats a constant 1.5% forecast (0.0709 against 0.0780), but a constant forecast equal to the live 24-hour rate, chosen with hindsight, would score 0.0737 (rate x (1 - rate), computed from the figures above), so the model's edge over that is small. The calibration table above shows under-forecasting in most bands. This repository does not analyse why, but the live batches mix a launch-time sample and an about-one-hour-old sample, which the training set did not.
- **Weak outcome definition.** "Still trading" is one trade in the hour before a check. A pool that CoinGecko stops returning, or that was not checked within 20 minutes of the horizon, is unresolved and left out of the score.
- **Coverage.** Only the pools the collector samples are forecast, not every Solana pool.
- **Not covered by Verify.** That CoinGecko's counts include every on-chain trade; that the operator committed every forecast it made.
- **No license file** is in the repository at the time of writing.

## Attribution

- Powered by [CoinGecko API](https://www.coingecko.com/en/api/). Pool data, trade counts, volumes and OHLCV come from its on-chain endpoints. The published forecast files include the inputs derived from that data and, per forecast, trade counts and volumes at the check times (`scripts/export-public.ts`).
- Pool pages link to [GeckoTerminal](https://www.geckoterminal.com/), and the site footer reads "Market data via CoinGecko API and GeckoTerminal".
- Transactions and accounts link to [Solana Explorer](https://explorer.solana.com/). The tools read from public Solana RPC endpoints: `api.devnet.solana.com`, `api.mainnet-beta.solana.com`, PublicNode (`solana-rpc.publicnode.com`) and Tatum's archive (`solana-mainnet.gateway.tatum.io`) in the browser.
- Fonts: League Gothic, Schibsted Grotesk and Fragment Mono, under the SIL Open Font License (`site/fonts/LICENSES.txt`).
- Built with [`@solana/web3.js`](https://github.com/solana-labs/solana-web3.js) and [Anchor](https://www.anchor-lang.com/).
