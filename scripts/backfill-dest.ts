import { config } from "../src/config.ts";
import { openDb, tx } from "../src/db.ts";
import { CoinGecko } from "../src/cg.ts";

const NET = config.network;
const db = openDb(config.dbPath);
const cg = new CoinGecko(db);
const cols = (db.prepare("PRAGMA table_info(backfill)").all() as { name: string }[]).map((c) => c.name);
for (const [name, type] of [["launchpad", "TEXT"], ["dest_pool", "TEXT"], ["dest_tx_h1", "INTEGER"], ["dest_checked_at", "INTEGER"]])
  if (!cols.includes(name)) db.exec(`ALTER TABLE backfill ADD COLUMN ${name} ${type}`);

async function multi(addresses: string[], endpoint: string): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let i = 0; i < addresses.length; i += 50) {
    const j = await cg.get(`/onchain/networks/${NET}/pools/multi/${addresses.slice(i, i + 50).join(",")}`, endpoint);
    for (const it of j.data ?? []) out.set(it.attributes.address, it.attributes);
  }
  return out;
}

const rows = db.prepare("SELECT pool, horizon FROM backfill WHERE dest_checked_at IS NULL").all() as { pool: string; horizon: number }[];
const now = await multi([...new Set(rows.map((r) => r.pool))], "backfill_pools_multi");
const dest = new Map<string, string>();
for (const [pool, attrs] of now) {
  const ld = attrs.launchpad_details;
  if (ld?.completed && ld?.migrated_destination_pool_address) dest.set(pool, ld.migrated_destination_pool_address);
}
const destNow = await multi([...new Set(dest.values())], "backfill_dest_multi");
const trades = (attrs: any) => Number(attrs?.transactions?.h1?.buys ?? 0) + Number(attrs?.transactions?.h1?.sells ?? 0);
const t = Math.floor(Date.now() / 1000);
const upd = db.prepare("UPDATE backfill SET launchpad = ?, dest_pool = ?, dest_tx_h1 = ?, dest_checked_at = ? WHERE pool = ? AND horizon = ?");
tx(db, () => {
  for (const r of rows) {
    const ld = now.get(r.pool)?.launchpad_details ?? null;
    const d = dest.get(r.pool) ?? null;
    upd.run(ld ? JSON.stringify(ld) : null, d, d && destNow.has(d) ? trades(destNow.get(d)) : null, t, r.pool, r.horizon);
  }
});
const summary = db
  .prepare(
    `SELECT horizon, COUNT(*) n, SUM(launchpad IS NOT NULL) launchpad, SUM(dest_pool IS NOT NULL) migrated,
            SUM(tx_h1_now > 0) own_alive, SUM(dest_tx_h1 > 0) dest_alive, SUM(tx_h1_now > 0 OR dest_tx_h1 > 0) alive
     FROM backfill GROUP BY horizon`,
  )
  .all();
console.log(JSON.stringify({ checked: rows.length, returned: now.size, migrated: dest.size, destReturned: destNow.size, summary }));
