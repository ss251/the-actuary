import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { Chain } from "../src/chain.ts";
import { EDGES_BP, HORIZONS, firstWindowLead, programState, scoreboard, scoreEntries } from "../site/actuary-verify.js";

// Writes everything the public site and the verifier need under site/data/: the ledger, each committed batch
// with its leaves and resolutions, the registered models, display rows per batch, calibration bins and a search index.
// The scoreboard is computed from the published outcome leaves of the batches committed since the program's last
// deploy whose every forecast names its pool's creation transaction, with the verifier's own functions, so a reader's
// recomputation matches it exactly.

const out = new URL("../site/data/", import.meta.url);
for (const d of ["", "batches", "models", "forecasts", "bins", "index"]) mkdirSync(new URL(d, out), { recursive: true });
const db = openDb(config.dbPath);
const ledger = new Chain({ readOnly: true }).ledger.toBase58();
const program = await programState(config.rpcUrl, config.programId);
const write = (path: string, value: unknown) => writeFileSync(new URL(path, out), JSON.stringify(value) + "\n");
const now = Math.floor(Date.now() / 1000);
const BASE_RATE_BP: Record<number, number> = { 24: 150, 72: 65 };

const models = db.prepare("SELECT hash, name, json, sig, registered_at FROM models ORDER BY registered_at").all() as any[];
const reports: Record<string, any> = {};
for (const m of models) {
  write(`models/${m.hash}.json`, JSON.parse(m.json));
  const rp = new URL(`../models/${m.name}.report.json`, import.meta.url);
  if (existsSync(rp)) reports[m.hash] = JSON.parse(readFileSync(rp, "utf8"));
}

const batches = db.prepare("SELECT * FROM batches WHERE status = 'committed' AND cluster = ? ORDER BY batch_id").all(config.cluster) as any[];
const resolutionsOf = db.prepare("SELECT * FROM resolutions WHERE batch_id = ? AND sig IS NOT NULL ORDER BY horizon");
const outcomeLeaves = db.prepare(
  "SELECT o.leaf FROM outcomes o JOIN forecasts f ON f.pool = o.pool WHERE f.batch_id = ? AND o.horizon = ? AND o.leaf IS NOT NULL ORDER BY o.leaf_hash",
);
const rowsOf = db.prepare(
  `SELECT f.pool, f.mint, f.dex, f.created_at, f.snapshot_at, f.forecast_at, f.p24_bp, f.p72_bp, f.leaf_index, f.inputs, f.leaf, p.name, p.symbol, p.cohort
   FROM forecasts f JOIN pools p USING (pool) WHERE f.batch_id = ? ORDER BY f.leaf_index`,
);
const outcomesOf = db.prepare("SELECT o.pool, o.horizon, o.status, o.checked_at, o.evidence FROM outcomes o JOIN forecasts f USING (pool) WHERE f.batch_id = ?");
const checksOf = db.prepare(
  `SELECT s.pool, s.checkpoint, s.source, s.status, s.taken_at,
          json_extract(s.data, '$.attributes.transactions.h1.buys') + json_extract(s.data, '$.attributes.transactions.h1.sells') AS trades,
          json_extract(s.data, '$.attributes.volume_usd.h1') AS vol
   FROM snapshots s JOIN forecasts f USING (pool)
   WHERE f.batch_id = ? AND s.source IN ('pools_multi', 'dest_multi') AND s.checkpoint IN ('h1', 'h6', 'h24', 'h48', 'h72')`,
);

const files: any[] = [];
const display = new Map<number, Map<string, any>>();
const recent: any[] = [];
const index = new Map<string, Map<string, [number, number][]>>();
const addIndex = (addr: string, hit: [number, number]) => {
  if (!addr) return;
  const key = String(addr.charCodeAt(0));
  const shard = index.get(key) ?? new Map();
  index.set(key, shard);
  shard.set(addr, [...(shard.get(addr) ?? []), hit]);
};
let forecasts = 0;

for (const b of batches) {
  const leaves = (db.prepare("SELECT leaf FROM forecasts WHERE batch_id = ? ORDER BY leaf_index").all(b.batch_id) as any[]).map((r) => r.leaf);
  const resolutions: Record<string, unknown> = {};
  for (const r of resolutionsOf.all(b.batch_id) as any[])
    resolutions[r.horizon] = {
      root: r.root,
      resolved: r.resolved,
      survived: r.survived,
      brier_e6: r.brier_e6,
      sig: r.sig,
      resolved_at: r.resolved_at,
      leaves: (outcomeLeaves.all(b.batch_id, r.horizon) as any[]).map((o) => o.leaf),
    };
  const file = {
    batch_id: b.batch_id,
    cluster: b.cluster,
    program: config.programId,
    ledger,
    address: b.address,
    sig: b.sig,
    root: b.root,
    count: b.count,
    window_start: b.window_start,
    window_end: b.window_end,
    committed_at: b.committed_at,
    committed_slot: b.committed_slot,
    model_hash: b.model_hash,
    leaves,
    resolutions,
  };
  write(`batches/${b.batch_id}.json`, file);
  files.push(file);

  const outcomes = new Map<string, any>();
  for (const o of outcomesOf.all(b.batch_id) as any[]) outcomes.set(`${o.pool}:${o.horizon}`, o);
  const checks = new Map<string, Record<string, unknown>>();
  for (const c of checksOf.all(b.batch_id) as any[]) {
    const m = checks.get(c.pool) ?? {};
    m[c.source === "dest_multi" ? `${c.checkpoint}_dest` : c.checkpoint] = { status: c.status, at: c.taken_at, trades: c.trades, vol: c.vol === null ? null : Math.round(Number(c.vol)) };
    checks.set(c.pool, m);
  }
  const rows = (rowsOf.all(b.batch_id) as any[]).map((r) => {
    const outcome: Record<string, unknown> = {};
    for (const h of HORIZONS) {
      const o = resolutions[h] ? outcomes.get(`${r.pool}:${h}`) : null;
      if (o) outcome[h] = { status: o.status, at: o.checked_at, evidence: JSON.parse(o.evidence ?? "null") };
    }
    addIndex(r.pool, [b.batch_id, r.leaf_index]);
    if (r.mint !== r.pool) addIndex(r.mint, [b.batch_id, r.leaf_index]);
    return {
      i: r.leaf_index,
      pool: r.pool,
      mint: r.mint,
      name: r.name,
      symbol: r.symbol,
      dex: r.dex,
      cohort: r.cohort,
      created_at: r.created_at,
      created_sig: JSON.parse(r.leaf).created_sig ?? null,
      snapshot_at: r.snapshot_at,
      forecast_at: r.forecast_at,
      p24: r.p24_bp,
      p72: r.p72_bp,
      inputs: JSON.parse(r.inputs),
      outcome,
      checks: checks.get(r.pool) ?? {},
    };
  });
  display.set(b.batch_id, new Map(rows.map((r) => [r.pool, r])));
  forecasts += rows.length;
  write(`forecasts/${b.batch_id}.json`, rows);
  for (const r of rows) recent.push({ batch: b.batch_id, ...r, checks: undefined, inputs: undefined });
}

const wilson = (k: number, n: number) => {
  const z = 1.645;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
};
const calibration: Record<number, unknown[]> = {};
const brier: Record<number, unknown> = {};
const proven = new Set(files.filter((f) => f.leaves.every((l: string) => JSON.parse(l).created_sig)).map((f) => f.batch_id));
const inTime = new Set(files.filter((f) => firstWindowLead(f.leaves.map((l: string) => JSON.parse(l)), f.committed_at) > 0).map((f) => f.batch_id));
const scored = files.filter((f) => f.committed_slot > program.deploySlot && proven.has(f.batch_id) && inTime.has(f.batch_id));
for (const h of HORIZONS) {
  const s = scoreboard(scored.flatMap((f) => scoreEntries(f, h)));
  const members = scored.flatMap((f) =>
    (f.resolutions[h]?.leaves ?? [])
      .map((l: string) => JSON.parse(l))
      .filter((o: any) => o.status === "alive" || o.status === "dead")
      .map((o: any) => {
        const r = display.get(f.batch_id)!.get(o.pool);
        return { p: h === 24 ? r.p24 : r.p72, alive: o.status === "alive" ? 1 : 0, batch: f.batch_id, i: r.i, symbol: r.symbol };
      }),
  );
  calibration[h] = s.bins.map(({ k, n, alive }: { k: number; n: number; alive: number }) => {
    const [lo, hi] = [EDGES_BP[k], EDGES_BP[k + 1]];
    const ms = members.filter((m) => m.p >= lo && m.p < hi);
    write(`bins/${h}-${k}.json`, ms.map((m) => [m.batch, m.i, m.symbol, m.p, m.alive]));
    if (!n) return { k, lo_bp: lo, hi_bp: hi, n };
    const [wlo, whi] = wilson(alive, n);
    return { k, lo_bp: lo, hi_bp: hi, n, alive, mean: ms.reduce((t, m) => t + m.p, 0) / n / 10000, observed: alive / n, lo: wlo, hi: whi };
  });
  brier[h] = s.n
    ? { n: s.n, alive: s.alive, model: s.brier, base_rate: members.reduce((t, m) => t + (BASE_RATE_BP[h] / 10000 - m.alive) ** 2, 0) / s.n, base_rate_bp: BASE_RATE_BP[h] }
    : { n: 0, base_rate_bp: BASE_RATE_BP[h] };
}

for (const [c, shard] of index) write(`index/${c}.json`, Object.fromEntries(shard));

const last = batches[batches.length - 1];
const nextCommit = Math.ceil((now - 300) / 3600) * 3600 + 300;
const pools = db.prepare("SELECT cohort, COUNT(*) n FROM pools GROUP BY cohort").all() as any[];
const current = models[models.length - 1];
write("ledger.json", {
  cluster: config.cluster,
  program: config.programId,
  authority: config.authorityPubkey,
  ledger,
  program_deployed_slot: program.deploySlot,
  models: models.map((m) => ({ hash: m.hash, name: m.name, sig: m.sig, registered_at: m.registered_at })),
  batches: batches.map((b) => ({ batch_id: b.batch_id, count: b.count, committed_at: b.committed_at, committed_slot: b.committed_slot, launch_proofs: proven.has(b.batch_id), committed_in_time: inTime.has(b.batch_id), sig: b.sig, address: b.address, resolved: Object.keys((resolutionsOf.all(b.batch_id) as any[]).reduce((a, r) => ({ ...a, [r.horizon]: 1 }), {})) })),
  generated_at: now,
});
write("summary.json", {
  generated_at: now,
  cluster: config.cluster,
  program: config.programId,
  ledger,
  model: current ? { hash: current.hash, name: current.name, sig: current.sig } : null,
  backfill: current ? reports[current.hash] ?? null : null,
  pools: Object.fromEntries(pools.map((p) => [p.cohort, p.n])),
  forecasts,
  batches: batches.length,
  last_batch: last ? { batch_id: last.batch_id, count: last.count, committed_at: last.committed_at, sig: last.sig } : null,
  next_commit_at: nextCommit,
  first_outcome_at: scored.length ? scored[0].committed_at + 24 * 3600 + 300 : null,
  calibration,
  brier,
  recent: recent.slice(-25).reverse(),
});
console.log(JSON.stringify({ models: models.length, batches: batches.length, scored: scored.length, forecasts, resolved24: (brier[24] as any).n, resolved72: (brier[72] as any).n }));
