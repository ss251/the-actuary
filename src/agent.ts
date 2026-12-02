import { readFileSync } from "node:fs";
import { config } from "./config.ts";
import { openDb, tx } from "./db.ts";
import { Chain } from "./chain.ts";
import { buildTree, canonical, leafHash, rootOf } from "./merkle.ts";
import { inputsFromPool, modelHash, predict, toBasisPoints, type Model } from "./model.ts";

const HORIZONS = [24, 72];
const MAX_SNAPSHOT_LAG = 900;
const GIVE_UP_AFTER = 50 * 3600;

const db = openDb(config.dbPath);
db.exec(`
  CREATE TABLE IF NOT EXISTS models (
    hash TEXT PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL, sig TEXT, registered_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS forecasts (
    pool TEXT PRIMARY KEY, mint TEXT NOT NULL, dex TEXT, created_at INTEGER NOT NULL,
    snapshot_at INTEGER NOT NULL, forecast_at INTEGER NOT NULL, p24_bp INTEGER NOT NULL, p72_bp INTEGER NOT NULL,
    model_hash TEXT NOT NULL, inputs TEXT NOT NULL, leaf TEXT NOT NULL, leaf_hash TEXT NOT NULL,
    batch_id INTEGER, leaf_index INTEGER
  );
  CREATE INDEX IF NOT EXISTS forecasts_batch ON forecasts(batch_id);
  CREATE TABLE IF NOT EXISTS batches (
    batch_id INTEGER PRIMARY KEY, cluster TEXT NOT NULL, root TEXT NOT NULL, count INTEGER NOT NULL,
    window_start INTEGER NOT NULL, window_end INTEGER NOT NULL, model_hash TEXT NOT NULL,
    status TEXT NOT NULL, sig TEXT, committed_at INTEGER, committed_slot INTEGER, address TEXT
  );
  CREATE TABLE IF NOT EXISTS outcomes (
    pool TEXT NOT NULL, horizon INTEGER NOT NULL, status TEXT NOT NULL, checked_at INTEGER,
    evidence TEXT, leaf TEXT, leaf_hash TEXT, PRIMARY KEY (pool, horizon)
  );
  CREATE TABLE IF NOT EXISTS resolutions (
    batch_id INTEGER NOT NULL, horizon INTEGER NOT NULL, root TEXT NOT NULL, resolved INTEGER NOT NULL,
    survived INTEGER NOT NULL, brier_e6 INTEGER NOT NULL, sig TEXT, resolved_at INTEGER,
    PRIMARY KEY (batch_id, horizon)
  );
`);

const nowS = () => Math.floor(Date.now() / 1000);
const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
const model: Model = JSON.parse(readFileSync(config.modelPath, "utf8"));
const mhash = modelHash(model);

async function ensureOnChain(chain: Chain) {
  if (!(await chain.getLedger())) log("ledger created", { sig: await chain.initLedger(), ledger: chain.ledger.toBase58() });
  const known = db.prepare("SELECT sig FROM models WHERE hash = ?").get(mhash) as { sig: string | null } | undefined;
  if (await chain.modelRegistered(Buffer.from(mhash, "hex"))) {
    if (!known) db.prepare("INSERT INTO models (hash, name, json) VALUES (?, ?, ?)").run(mhash, model.name, JSON.stringify(model));
    return;
  }
  const sig = await chain.registerModel(Buffer.from(mhash, "hex"), model.name);
  db.prepare("INSERT OR REPLACE INTO models (hash, name, json, sig, registered_at) VALUES (?, ?, ?, ?, ?)").run(mhash, model.name, JSON.stringify(model), sig, nowS());
  log("model registered", { model: model.name, hash: mhash, sig });
}

function makeForecasts(now: number): number {
  const rows = db
    .prepare(
      `SELECT p.pool, p.mint, p.dex, p.created_at, s.taken_at, s.due_at, s.data FROM pools p
       JOIN snapshots s ON s.pool = p.pool AND s.checkpoint = 'h1' AND s.source = 'pools_multi' AND s.status = 'ok'
       WHERE NOT EXISTS (SELECT 1 FROM forecasts f WHERE f.pool = p.pool) AND s.taken_at - s.due_at <= ?`,
    )
    .all(MAX_SNAPSHOT_LAG) as any[];
  const insert = db.prepare(
    "INSERT INTO forecasts (pool, mint, dex, created_at, snapshot_at, forecast_at, p24_bp, p72_bp, model_hash, inputs, leaf, leaf_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  tx(db, () => {
    for (const r of rows) {
      const inputs = inputsFromPool(JSON.parse(r.data).attributes);
      const p24 = toBasisPoints(predict(model, "h24", inputs));
      const p72 = Math.min(p24, toBasisPoints(predict(model, "h72", inputs)));
      const leaf = {
        v: 1,
        pool: r.pool,
        mint: r.mint,
        dex: r.dex ?? "other",
        created_at: r.created_at,
        snapshot_at: r.taken_at,
        forecast_at: now,
        p24_bp: p24,
        p72_bp: p72,
        inputs,
        model: mhash,
      };
      insert.run(r.pool, r.mint, r.dex, r.created_at, r.taken_at, now, p24, p72, mhash, JSON.stringify(inputs), canonical(leaf), leafHash(leaf).toString("hex"));
    }
  });
  return rows.length;
}

async function reconcileSending(chain: Chain) {
  const stuck = db.prepare("SELECT batch_id, root FROM batches WHERE status = 'sending' AND cluster = ?").all(config.cluster) as any[];
  for (const b of stuck) {
    const acc = await chain.getBatch(b.batch_id);
    if (acc && acc.root.toString("hex") === b.root) {
      db.prepare("UPDATE batches SET status = 'committed', committed_at = ?, committed_slot = ?, address = ? WHERE batch_id = ?").run(acc.committedAt, acc.committedSlot, acc.address, b.batch_id);
      log("reconciled batch", { batch: b.batch_id });
    } else {
      tx(db, () => {
        db.prepare("UPDATE forecasts SET batch_id = NULL, leaf_index = NULL WHERE batch_id = ?").run(b.batch_id);
        db.prepare("DELETE FROM batches WHERE batch_id = ?").run(b.batch_id);
      });
      log("dropped unsent batch", { batch: b.batch_id });
    }
  }
}

async function commitPending(chain: Chain) {
  await reconcileSending(chain);
  const pending = db
    .prepare("SELECT pool, leaf_hash, forecast_at FROM forecasts WHERE batch_id IS NULL AND model_hash = ? ORDER BY leaf_hash")
    .all(mhash) as any[];
  if (!pending.length) return log("nothing to commit");
  const ledger = await chain.getLedger();
  if (!ledger) throw new Error("ledger missing");
  const batchId = ledger.batchCount;
  const root = rootOf(buildTree(pending.map((p) => Buffer.from(p.leaf_hash, "hex"))));
  const windowStart = Math.min(...pending.map((p) => p.forecast_at));
  const windowEnd = Math.max(...pending.map((p) => p.forecast_at));
  for (let i = 0; i < 60 && (await chain.clockNow()) < windowEnd; i++) await new Promise((r) => setTimeout(r, 2000));
  tx(db, () => {
    db.prepare("INSERT INTO batches (batch_id, cluster, root, count, window_start, window_end, model_hash, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'sending')").run(batchId, config.cluster, root.toString("hex"), pending.length, windowStart, windowEnd, mhash);
    const upd = db.prepare("UPDATE forecasts SET batch_id = ?, leaf_index = ? WHERE pool = ?");
    pending.forEach((p, i) => upd.run(batchId, i, p.pool));
  });
  let sig: string | null = null;
  try {
    sig = await chain.commitBatch(batchId, Buffer.from(mhash, "hex"), root, pending.length, windowStart, windowEnd);
  } catch (e) {
    log("commit send failed; checking chain", { batch: batchId, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
  }
  const acc = await chain.getBatch(batchId);
  if (!acc || !acc.root.equals(root)) {
    await reconcileSending(chain);
    throw new Error(`batch ${batchId} not on chain`);
  }
  db.prepare("UPDATE batches SET status = 'committed', sig = ?, committed_at = ?, committed_slot = ?, address = ? WHERE batch_id = ?").run(sig, acc.committedAt, acc.committedSlot, acc.address, batchId);
  log("batch committed", { batch: batchId, count: pending.length, root: root.toString("hex"), sig, address: acc.address, committedAt: acc.committedAt });
}

function trades(attributes: any): number {
  const t = attributes?.transactions?.h1 ?? {};
  return Number(t.buys ?? 0) + Number(t.sells ?? 0);
}

function outcomeOf(pool: string, horizon: number): { status: string; checkedAt: number | null; evidence: Record<string, unknown> } | null {
  const cp = `h${horizon}`;
  const s = db.prepare("SELECT status, taken_at, data FROM snapshots WHERE pool = ? AND checkpoint = ? AND source = 'pools_multi'").get(pool, cp) as any;
  if (!s) return null;
  if (s.status !== "ok") return { status: "unresolved", checkedAt: s.taken_at, evidence: { reason: s.status } };
  const a = JSON.parse(s.data).attributes;
  const own = trades(a);
  if (own > 0) return { status: "alive", checkedAt: s.taken_at, evidence: { trades_h1: own } };
  const ld = a?.launchpad_details;
  if (ld?.completed && ld?.migrated_destination_pool_address) {
    const d = db.prepare("SELECT status, data FROM snapshots WHERE pool = ? AND checkpoint = ? AND source = 'dest_multi'").get(pool, cp) as any;
    if (!d || d.status !== "ok") return { status: "unresolved", checkedAt: s.taken_at, evidence: { reason: "migrated; destination not checked", dest: ld.migrated_destination_pool_address } };
    const dt = trades(JSON.parse(d.data).attributes);
    return { status: dt > 0 ? "alive" : "dead", checkedAt: s.taken_at, evidence: { trades_h1: 0, dest: ld.migrated_destination_pool_address, dest_trades_h1: dt } };
  }
  return { status: "dead", checkedAt: s.taken_at, evidence: { trades_h1: 0 } };
}

async function resolveDue(chain: Chain, now: number) {
  for (const h of HORIZONS) {
    const due = db
      .prepare(
        `SELECT * FROM batches b WHERE b.status = 'committed' AND b.cluster = ? AND b.committed_at + ? <= ?
         AND NOT EXISTS (SELECT 1 FROM resolutions r WHERE r.batch_id = b.batch_id AND r.horizon = ? AND r.sig IS NOT NULL)
         ORDER BY b.batch_id`,
      )
      .all(config.cluster, h * 3600, now, h) as any[];
    for (const b of due) {
      const fs = db.prepare("SELECT pool, p24_bp, p72_bp FROM forecasts WHERE batch_id = ? ORDER BY leaf_index").all(b.batch_id) as any[];
      const outs = fs.map((f) => ({ f, o: outcomeOf(f.pool, h) }));
      const waiting = outs.filter((x) => !x.o).length;
      if (waiting && now < b.committed_at + h * 3600 + GIVE_UP_AFTER) {
        log("resolution waiting for checks", { batch: b.batch_id, horizon: h, waiting });
        continue;
      }
      const leaves: Buffer[] = [];
      let resolved = 0;
      let survived = 0;
      let brier = 0;
      tx(db, () => {
        for (const { f, o } of outs) {
          const out = o ?? { status: "unresolved", checkedAt: null, evidence: { reason: "never checked" } };
          let leaf: Record<string, unknown> | null = null;
          if (out.status !== "unresolved") {
            const alive = out.status === "alive" ? 1 : 0;
            const p = (h === 24 ? f.p24_bp : f.p72_bp) / 10000;
            resolved++;
            survived += alive;
            brier += (p - alive) ** 2;
            leaf = { v: 1, pool: f.pool, horizon: h, alive, checked_at: out.checkedAt, evidence: out.evidence };
            leaves.push(leafHash(leaf));
          }
          db.prepare("INSERT OR REPLACE INTO outcomes (pool, horizon, status, checked_at, evidence, leaf, leaf_hash) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
            f.pool, h, out.status, out.checkedAt, JSON.stringify(out.evidence), leaf ? canonical(leaf) : null, leaf ? leafHash(leaf).toString("hex") : null,
          );
        }
      });
      leaves.sort(Buffer.compare);
      const root = leaves.length ? rootOf(buildTree(leaves)) : Buffer.alloc(32);
      const brierE6 = resolved ? Math.round((brier / resolved) * 1e6) : 0;
      db.prepare("INSERT OR REPLACE INTO resolutions (batch_id, horizon, root, resolved, survived, brier_e6) VALUES (?, ?, ?, ?, ?, ?)").run(b.batch_id, h, root.toString("hex"), resolved, survived, brierE6);
      let sig: string | null = null;
      try {
        sig = await chain.resolveBatch(b.batch_id, h, root, resolved, survived, brierE6);
      } catch (e) {
        const acc = await chain.getBatch(b.batch_id);
        const r = acc?.resolutions[h === 24 ? 0 : 1];
        if (!r || !r.outcomesRoot.equals(root)) throw e;
      }
      db.prepare("UPDATE resolutions SET sig = ?, resolved_at = ? WHERE batch_id = ? AND horizon = ?").run(sig, nowS(), b.batch_id, h);
      log("batch resolved", { batch: b.batch_id, horizon: h, resolved, survived, brierE6, sig });
    }
  }
}

async function tick() {
  const chain = new Chain();
  await ensureOnChain(chain);
  const now = nowS();
  try {
    await resolveDue(chain, now);
  } catch (e) {
    log("resolution failed", { error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
  }
  const made = makeForecasts(now);
  log("forecasts made", { n: made, model: model.name });
  await commitPending(chain);
}

const cmd = process.argv[2] ?? "tick";
if (cmd === "init") await ensureOnChain(new Chain());
else if (cmd === "tick") await tick();
else throw new Error(`unknown command ${cmd}`);
