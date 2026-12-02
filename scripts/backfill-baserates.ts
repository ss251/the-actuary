import { config } from "../src/config.ts";
import { openDb, tx } from "../src/db.ts";
import { CoinGecko } from "../src/cg.ts";

const NET = config.network;
const db = openDb(config.dbPath);
const cg = new CoinGecko(db);
const nowS = () => Math.floor(Date.now() / 1000);
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

db.exec(`
  CREATE TABLE IF NOT EXISTS backfill (
    pool TEXT NOT NULL,
    horizon INTEGER NOT NULL,
    dex TEXT,
    base_mint TEXT,
    quote_mint TEXT,
    created_at INTEGER NOT NULL,
    observed_at INTEGER NOT NULL,
    age_h REAL NOT NULL,
    tx_h1_now INTEGER NOT NULL,
    vol_h1_now REAL,
    pool_now TEXT,
    ohlcv TEXT,
    PRIMARY KEY (pool, horizon)
  );
`);
const insert = db.prepare(
  "INSERT OR IGNORE INTO backfill (pool, horizon, dex, base_mint, quote_mint, created_at, observed_at, age_h, tx_h1_now, vol_h1_now, pool_now) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
const setOhlcv = db.prepare("UPDATE backfill SET ohlcv = ? WHERE pool = ? AND horizon = ?");
const strip = (id?: string) => (id?.startsWith(`${NET}_`) ? id.slice(NET.length + 1) : id ?? null);

function keep(items: any[], horizon: number, lo: number, hi: number): number {
  const t = nowS();
  let n = 0;
  tx(db, () => {
    for (const it of items) {
      const a = it.attributes;
      const created = Math.floor(Date.parse(a.pool_created_at) / 1000);
      const age = (t - created) / 3600;
      if (age < lo || age > hi) continue;
      const h1 = a.transactions?.h1 ?? {};
      const r = insert.run(a.address, horizon, it.relationships?.dex?.data?.id ?? null, strip(it.relationships?.base_token?.data?.id), strip(it.relationships?.quote_token?.data?.id), created, t, age, (h1.buys ?? 0) + (h1.sells ?? 0), Number(a.volume_usd?.h1 ?? 0), JSON.stringify(a));
      n += Number(r.changes);
    }
  });
  return n;
}

async function sample24(target: number) {
  let page = 2400;
  const lo = 24.0, hi = 24.6;
  for (let i = 0; i < 6; i++) {
    const j = await cg.get(`/onchain/networks/${NET}/new_pools?page=${page}`, "backfill_new_pools");
    const ages = (j.data ?? []).map((x: any) => (nowS() - Date.parse(x.attributes.pool_created_at) / 1000) / 3600);
    const age = ages.reduce((a: number, b: number) => a + b, 0) / Math.max(1, ages.length);
    log("seek", { page, age: age.toFixed(3) });
    if (age >= lo && age <= lo + 0.1) break;
    page = Math.max(1, Math.round(page + (lo + 0.05 - age) * 100));
  }
  let got = 0;
  for (let k = 0; got < target && k < target / 10; k++, page++) {
    const j = await cg.get(`/onchain/networks/${NET}/new_pools?page=${page}&include=dex`, "backfill_new_pools");
    got += keep(j.data ?? [], 24, lo, hi);
  }
  log("sample24", { got, lastPage: page });
}

async function sample72(target: number) {
  let got = 0;
  for (let page = 1; got < target && page <= 60; page++) {
    const j = await cg.get(`/onchain/pools/megafilter?networks=${NET}&pool_created_hour_min=72&pool_created_hour_max=73&sort=pool_created_at_desc&include=dex&page=${page}`, "backfill_megafilter");
    if (!(j.data ?? []).length) break;
    got += keep(j.data ?? [], 72, 72.0, 73.0);
  }
  log("sample72", { got });
}

async function firstHour() {
  const rows = db.prepare("SELECT pool, horizon, created_at FROM backfill WHERE ohlcv IS NULL").all() as { pool: string; horizon: number; created_at: number }[];
  log("ohlcv todo", { n: rows.length });
  for (const r of rows) {
    try {
      const j = await cg.get(`/onchain/networks/${NET}/pools/${r.pool}/ohlcv/minute?aggregate=1&before_timestamp=${r.created_at + 3600}&limit=70&currency=usd`, "backfill_ohlcv");
      setOhlcv.run(JSON.stringify(j?.data?.attributes?.ohlcv_list ?? []), r.pool, r.horizon);
    } catch (e) {
      setOhlcv.run(JSON.stringify({ error: e instanceof Error ? e.message.slice(0, 200) : String(e) }), r.pool, r.horizon);
    }
  }
}

const [n24 = "1000", n72 = "600"] = process.argv.slice(2);
await sample24(Number(n24));
await sample72(Number(n72));
await firstHour();
const summary = db.prepare("SELECT horizon, COUNT(*) n, SUM(tx_h1_now > 0) alive, SUM(ohlcv IS NOT NULL) with_ohlcv FROM backfill GROUP BY horizon").all();
log("done", { summary, callsToday: cg.callsToday() });
