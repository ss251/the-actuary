import type { DatabaseSync } from "node:sqlite";
import { config, type Checkpoint } from "./config.ts";
import { openDb, tx } from "./db.ts";
import { CoinGecko, HttpError } from "./cg.ts";
import { sha256 } from "./merkle.ts";

const NET = config.network;
const MAJORS = new Set([
  "So11111111111111111111111111111111111111112",
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB",
]);
const BATCH = 50;
const TOKEN_INFO_BATCH = 25;

const db: DatabaseSync = openDb(config.dbPath);
const cg = new CoinGecko(db);
const nowS = () => Math.floor(Date.now() / 1000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

const q = {
  insertPool: db.prepare(
    "INSERT OR IGNORE INTO pools (pool, mint, base_mint, quote_mint, dex, name, symbol, created_at, discovered_at, poll_id, cohort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ),
  insertSnap: db.prepare(
    "INSERT OR REPLACE INTO snapshots (pool, checkpoint, source, due_at, taken_at, status, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ),
  insertPoll: db.prepare(
    "INSERT INTO polls (ts, pages, n, fresh, newest_created, oldest_created) VALUES (?, ?, ?, ?, ?, ?)",
  ),
  setMeta: db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)"),
  getMeta: db.prepare("SELECT v FROM meta WHERE k = ?"),
  due: db.prepare(
    `SELECT pool, mint, created_at FROM pools p
     WHERE p.created_at + ? <= ?
       AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.checkpoint = ? AND s.source = ?)
     ORDER BY p.created_at LIMIT ?`,
  ),
  dueTokenInfo: db.prepare(
    `SELECT p.pool, p.mint, p.created_at, m.data FROM pools p
     JOIN snapshots m ON m.pool = p.pool AND m.checkpoint = ? AND m.source = 'pools_multi'
     WHERE NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.pool = p.pool AND s.checkpoint = ? AND s.source = 'token_info')
     ORDER BY p.created_at LIMIT ?`,
  ),
};

type Due = { pool: string; mint: string; created_at: number };

const stripNet = (id: string | undefined) => (id?.startsWith(`${NET}_`) ? id.slice(NET.length + 1) : id ?? null);

async function discover() {
  const t = nowS();
  const items: any[] = [];
  const included = new Map<string, any>();
  for (const page of config.discovery.pages) {
    const j = await cg.get(`/onchain/networks/${NET}/new_pools?page=${page}&include=base_token,quote_token,dex`, "new_pools");
    for (const it of j.data ?? []) items.push(it);
    for (const inc of j.included ?? []) included.set(inc.id, inc);
  }
  const created = items.map((it) => Math.floor(Date.parse(it.attributes?.pool_created_at) / 1000) || t);
  if (!items.length) {
    log("discovery returned no pools");
    return;
  }
  const fresh = tx(db, () => {
    const pollId = Number(
      q.insertPoll.run(t, config.discovery.pages.join(","), items.length, 0, Math.max(...created), Math.min(...created)).lastInsertRowid,
    );
    let n = 0;
    items.forEach((it, i) => {
      const a = it.attributes;
      const rel = it.relationships ?? {};
      const base = stripNet(rel.base_token?.data?.id);
      const quote = stripNet(rel.quote_token?.data?.id);
      const mint = base && MAJORS.has(base) && quote && !MAJORS.has(quote) ? quote : base;
      if (!mint || !a?.address) return;
      const token = included.get(`${NET}_${mint}`)?.attributes ?? null;
      const r = q.insertPool.run(a.address, mint, base, quote, rel.dex?.data?.id ?? null, a.name ?? null, token?.symbol ?? null, created[i], t, pollId, "birth");
      if (!r.changes) return;
      n++;
      q.insertSnap.run(a.address, "discovery", "new_pools", created[i], t, "ok", JSON.stringify({ attributes: a, relationships: rel, token }));
    });
    db.prepare("UPDATE polls SET fresh = ? WHERE id = ?").run(n, pollId);
    return n;
  });
  const span = Math.max(...created) - Math.min(...created);
  log("discovery", { seen: items.length, fresh, spanSec: span, newest: new Date(Math.max(...created) * 1000).toISOString() });
}

let scanPage = 110;

async function scanActive() {
  const { pages, targetAgeSec, minAgeSec, maxAgeSec } = config.activeScan;
  if (cg.callsToday() >= config.budget.softDailyCalls) return log("active scan skipped for budget");
  const fetchPage = (n: number) =>
    cg.get(`/onchain/networks/${NET}/new_pools?page=${n}&include=base_token,quote_token,dex`, "scan_new_pools");
  const ageOf = (it: any, t: number) => t - Math.floor(Date.parse(it.attributes?.pool_created_at) / 1000);
  let first: any = null;
  for (let i = 0; i < 4; i++) {
    first = await fetchPage(scanPage);
    const t = nowS();
    const ages = (first.data ?? []).map((it: any) => ageOf(it, t)).sort((a: number, b: number) => a - b);
    if (ages.length < 2) break;
    const off = Math.round((targetAgeSec - ages[0]) / Math.max(5, ages[ages.length - 1] - ages[0]));
    if (Math.abs(off) <= 1) break;
    scanPage = Math.max(1, scanPage + off);
  }
  const responses = [first];
  for (let k = 1; k < pages; k++) responses.push(await fetchPage(scanPage + k));
  const items: any[] = [];
  const included = new Map<string, any>();
  for (const j of responses) {
    for (const it of j?.data ?? []) items.push(it);
    for (const inc of j?.included ?? []) included.set(inc.id, inc);
  }
  const t = nowS();
  const kept = tx(db, () => {
    let n = 0;
    for (const it of items) {
      const a = it.attributes;
      const age = ageOf(it, t);
      if (!a?.address || !(age >= minAgeSec && age <= maxAgeSec) || tradesIn(a, "m30") === 0) continue;
      const rel = it.relationships ?? {};
      const base = stripNet(rel.base_token?.data?.id);
      const quote = stripNet(rel.quote_token?.data?.id);
      const mint = base && MAJORS.has(base) && quote && !MAJORS.has(quote) ? quote : base;
      if (!mint) continue;
      const token = included.get(`${NET}_${mint}`)?.attributes ?? null;
      const r = q.insertPool.run(a.address, mint, base, quote, rel.dex?.data?.id ?? null, a.name ?? null, token?.symbol ?? null, t - age, t, null, "active1h");
      if (!r.changes) continue;
      n++;
      q.insertSnap.run(a.address, "scan", "new_pools", t, t, "ok", JSON.stringify({ attributes: a, relationships: rel, token }));
    }
    return n;
  });
  log("active scan", { page: scanPage, seen: items.length, kept });
}

async function getMulti(prefix: string, ids: string[], endpoint: string): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  try {
    const j = await cg.get(prefix + ids.join(","), endpoint);
    for (const it of j.data ?? []) if (it?.attributes?.address) out.set(it.attributes.address, it);
    return out;
  } catch (e) {
    const clientError = e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429;
    if (!clientError) throw e;
    if (ids.length === 1) return out;
    const mid = ids.length >> 1;
    const a = await getMulti(prefix, ids.slice(0, mid), endpoint);
    const b = await getMulti(prefix, ids.slice(mid), endpoint);
    return new Map([...a, ...b]);
  }
}

function store(cp: Checkpoint, source: string, rows: Due[], t: number, pick: (r: Due) => any, status?: string) {
  tx(db, () => {
    for (const r of rows) {
      const it = status ? null : pick(r);
      const data = it ? JSON.stringify({ attributes: it.attributes, relationships: it.relationships ?? null }) : null;
      q.insertSnap.run(r.pool, cp.name, source, r.created_at + cp.offsetSec, t, status ?? (it ? "ok" : "missing"), data);
    }
  });
}

const tradesIn = (attributes: any, w: string) => {
  const t = attributes?.transactions?.[w] ?? {};
  return Number(t.buys ?? 0) + Number(t.sells ?? 0);
};

async function fetchSource(cp: Checkpoint, source: string, rows: Due[], t: number) {
  if (source === "pools_multi") {
    const found = await getMulti(`/onchain/networks/${NET}/pools/multi/`, rows.map((r) => r.pool), "pools_multi");
    store(cp, source, rows, t, (r) => found.get(r.pool));
    const dests = new Map<string, string>();
    for (const r of rows) {
      const ld = found.get(r.pool)?.attributes?.launchpad_details;
      if (ld?.completed && ld?.migrated_destination_pool_address) dests.set(r.pool, ld.migrated_destination_pool_address);
    }
    if (!dests.size) return;
    try {
      const dfound = await getMulti(`/onchain/networks/${NET}/pools/multi/`, [...new Set(dests.values())], "dest_multi");
      store(cp, "dest_multi", rows.filter((r) => dests.has(r.pool)), t, (r) => dfound.get(dests.get(r.pool)!));
    } catch (e) {
      log("destination check failed", { checkpoint: cp.name, n: dests.size, error: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (source === "tokens_multi") {
    const mints = [...new Set(rows.map((r) => r.mint))];
    const found = await getMulti(`/onchain/networks/${NET}/tokens/multi/`, mints, "tokens_multi");
    store(cp, source, rows, t, (r) => found.get(r.mint));
    return;
  }
  if (cg.callsToday() >= config.budget.softDailyCalls) {
    store(cp, source, rows, t, () => null, "skipped_budget");
    log("token_info skipped for budget", { checkpoint: cp.name, n: rows.length });
    return;
  }
  const quiet = rows.filter((r: any) => !r.data || tradesIn(JSON.parse(r.data).attributes, "m30") === 0);
  if (quiet.length) store(cp, source, quiet, t, () => null, "skipped_inactive");
  rows = rows.filter((r) => !quiet.includes(r));
  const unsampled = rows.filter((r) => sha256(r.pool)[0] >= 256 * config.budget.tokenInfoSample);
  if (unsampled.length) store(cp, source, unsampled, t, () => null, "skipped_sample");
  rows = rows.filter((r) => !unsampled.includes(r));
  const found = new Map<string, any>();
  for (const mint of new Set(rows.map((r) => r.mint))) {
    try {
      const j = await cg.get(`/onchain/networks/${NET}/tokens/${mint}/info`, "token_info");
      if (j?.data) found.set(mint, j.data);
    } catch (e) {
      if (!(e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
    }
  }
  store(cp, source, rows, t, (r) => found.get(r.mint));
}

async function runCheckpoint(cp: Checkpoint) {
  const sources = cp.tokenInfo ? ["pools_multi", "tokens_multi", "token_info"] : ["pools_multi", "tokens_multi"];
  for (const source of sources) {
    const size = source === "token_info" ? TOKEN_INFO_BATCH : BATCH;
    for (let guard = 0; guard < 40; guard++) {
      const t = nowS();
      const rows = (source === "token_info" ? q.dueTokenInfo.all(cp.name, cp.name, size) : q.due.all(cp.offsetSec, t, cp.name, source, size)) as Due[];
      if (!rows.length) break;
      if (source === "token_info") {
        await fetchSource(cp, source, rows, t);
        log("checkpoint", { checkpoint: cp.name, source, n: rows.length });
        continue;
      }
      const expired = rows.filter((r) => t - (r.created_at + cp.offsetSec) > cp.maxLateSec);
      if (expired.length) {
        store(cp, source, expired, t, () => null, "expired");
        log("expired", { checkpoint: cp.name, source, n: expired.length });
        continue;
      }
      const overdue = t - (rows[0].created_at + cp.offsetSec);
      if (rows.length < size && overdue < cp.toleranceSec) break;
      if (cg.callsToday() >= config.budget.hardDailyCalls && cp.name !== "h24" && cp.name !== "h72") {
        log("hard budget reached; deferring", { checkpoint: cp.name, source });
        break;
      }
      await fetchSource(cp, source, rows, t);
      log("checkpoint", { checkpoint: cp.name, source, n: rows.length, lateSec: overdue });
    }
  }
}

let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));

async function main() {
  q.setMeta.run("started_at", String(nowS()));
  log("collector started", { db: config.dbPath, cluster: config.cluster, callsToday: cg.callsToday() });
  let nextDiscovery = Number((q.getMeta.get("next_discovery") as { v: string } | undefined)?.v ?? 0);
  let nextScan = Number((q.getMeta.get("next_scan") as { v: string } | undefined)?.v ?? 0);
  while (!stopping) {
    try {
      if (nowS() >= nextDiscovery) {
        nextDiscovery = nowS() + config.discovery.everySec;
        q.setMeta.run("next_discovery", String(nextDiscovery));
        await discover();
      }
    } catch (e) {
      log("discovery failed", { error: e instanceof Error ? e.message : String(e) });
    }
    try {
      if (nowS() >= nextScan) {
        nextScan = nowS() + config.activeScan.everySec;
        q.setMeta.run("next_scan", String(nextScan));
        await scanActive();
      }
    } catch (e) {
      log("active scan failed", { error: e instanceof Error ? e.message : String(e) });
    }
    for (const cp of config.checkpoints) {
      try {
        await runCheckpoint(cp);
      } catch (e) {
        log("checkpoint failed", { checkpoint: cp.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
    q.setMeta.run("heartbeat", String(nowS()));
    for (let i = 0; i < config.tickSec && !stopping; i++) await sleep(1000);
  }
  log("collector stopped");
  db.close();
}

await main();
