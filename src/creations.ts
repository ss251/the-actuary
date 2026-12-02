import { PublicKey } from "@solana/web3.js";
import { config } from "./config.ts";
import { openDb } from "./db.ts";

// Finds the mainnet transaction that created each pool the agent is about to forecast: the pool's oldest successful
// signature, kept only when that transaction took the pool account from no balance to a balance. A PumpSwap pool made
// by a pump.fun graduation is looked up through its token's bonding curve instead, because sniper bots can send tens of
// thousands of transactions naming the new pool in its first minutes, while the migration that created it is one of
// the curve's last. The agent puts the signature and its block time in the forecast leaf, and the verifier reads the
// transaction back from mainnet.
// actuary-creations.timer runs this every five minutes; it paces itself under the public RPC's limits and stops after
// BUDGET_MS, leaving the rest for the next run.

const PAGE = 1000;
const MAX_PAGES = 30;
const MAX_TRIES = 3;
const GAP_MS = 400;
const PUMP = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
const BUDGET_MS = 4 * 60 * 1000;
const MAX_SNAPSHOT_LAG = 900;

const db = openDb(config.dbPath);
const nowS = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, Math.max(0, ms)));
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

let last = 0;
async function rpc(method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    await sleep(last + GAP_MS - Date.now());
    last = Date.now();
    const r = await fetch(config.mainnetRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const j: any = await r.json().catch(() => null);
    if ((r.status === 429 || /too many requests/i.test(j?.error?.message ?? "")) && attempt < 6) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (!j) throw new Error(`${method}: HTTP ${r.status}`);
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
}

type Creation = { status: string; sig?: string; slot?: number; blockTime?: number };

async function created(sig: string, pool: string): Promise<Creation | null> {
  const t = await rpc("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1 }]);
  if (!t) throw new Error("transaction not served yet");
  const keys = [...t.transaction.message.accountKeys, ...(t.meta.loadedAddresses?.writable ?? []), ...(t.meta.loadedAddresses?.readonly ?? [])];
  const i = keys.indexOf(pool);
  return !t.meta.err && i >= 0 && t.meta.preBalances[i] === 0 && t.meta.postBalances[i] > 0 ? { status: "ok", sig, slot: t.slot, blockTime: t.blockTime } : null;
}

async function viaBondingCurve(pool: string, mint: string, createdAt: number): Promise<Creation | null> {
  const curve = PublicKey.findProgramAddressSync([Buffer.from("bonding-curve"), new PublicKey(mint).toBuffer()], PUMP)[0].toBase58();
  let before: string | undefined;
  for (let page = 0; page < 3; page++) {
    const sigs: any[] = await rpc("getSignaturesForAddress", [curve, { limit: PAGE, ...(before ? { before } : {}) }]);
    const near = sigs.filter((s) => !s.err && Math.abs(s.blockTime - createdAt) <= 60).sort((a, b) => Math.abs(a.blockTime - createdAt) - Math.abs(b.blockTime - createdAt));
    for (const s of near.slice(0, 8)) {
      const c = await created(s.signature, pool);
      if (c) return c;
    }
    if (sigs.length < PAGE || sigs[sigs.length - 1].blockTime < createdAt - 60) return null;
    before = sigs[sigs.length - 1].signature;
  }
  return null;
}

async function creationOf(pool: string, dex: string | null, mint: string, createdAt: number): Promise<Creation> {
  if (dex === "pumpswap") {
    const c = await viaBondingCurve(pool, mint, createdAt);
    if (c) return c;
  }
  let before: string | undefined;
  let oldest: any = null;
  for (let page = 0; ; page++) {
    if (page === MAX_PAGES) return { status: "too many transactions" };
    const sigs: any[] = await rpc("getSignaturesForAddress", [pool, { limit: PAGE, ...(before ? { before } : {}) }]);
    oldest = sigs.findLast((s) => !s.err) ?? oldest;
    if (sigs.length < PAGE) break;
    before = sigs[sigs.length - 1].signature;
  }
  if (!oldest) return { status: "no transactions" };
  return (await created(oldest.signature, pool)) ?? { status: "oldest transaction did not create it" };
}

const started = Date.now();
const due = db
  .prepare(
    `SELECT p.pool, p.dex, COALESCE(p.base_mint, p.mint) AS mint, p.created_at FROM pools p
     JOIN snapshots s ON s.pool = p.pool AND s.checkpoint = 'h1' AND s.source = 'pools_multi' AND s.status = 'ok'
     LEFT JOIN creations c ON c.pool = p.pool
     WHERE s.taken_at - s.due_at <= ? AND (c.pool IS NULL OR (c.status = 'retry' AND c.tries < ?))
       AND NOT EXISTS (SELECT 1 FROM forecasts f WHERE f.pool = p.pool)
     ORDER BY s.taken_at`,
  )
  .all(MAX_SNAPSHOT_LAG, MAX_TRIES) as { pool: string; dex: string | null; mint: string; created_at: number }[];
const put = db.prepare(
  `INSERT INTO creations (pool, status, sig, slot, block_time, tries, checked_at) VALUES (?, ?, ?, ?, ?, 1, ?)
   ON CONFLICT (pool) DO UPDATE SET status = excluded.status, sig = excluded.sig, slot = excluded.slot,
     block_time = excluded.block_time, tries = creations.tries + 1, checked_at = excluded.checked_at`,
);
const counts: Record<string, number> = {};
let errors = 0;
for (const { pool, dex, mint, created_at } of due) {
  if (Date.now() - started > BUDGET_MS) break;
  let c: Creation;
  try {
    c = await creationOf(pool, dex, mint, created_at);
  } catch (e) {
    if (errors++ < 3) log("lookup failed", { pool, error: e instanceof Error ? e.message.slice(0, 200) : String(e) });
    c = { status: "retry" };
  }
  put.run(pool, c.status, c.sig ?? null, c.slot ?? null, c.blockTime ?? null, nowS());
  counts[c.status] = (counts[c.status] ?? 0) + 1;
}
log("creations", { due: due.length, ...counts, secs: Math.round((Date.now() - started) / 1000) });
