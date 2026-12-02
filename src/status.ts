import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";

const db = new DatabaseSync(config.dbPath, { readOnly: true });
const now = Math.floor(Date.now() / 1000);
const all = (sql: string, ...p: any[]) => db.prepare(sql).all(...p);
const one = (sql: string, ...p: any[]) => db.prepare(sql).get(...p);
const meta = Object.fromEntries((all("SELECT k, v FROM meta") as { k: string; v: string }[]).map((r) => [r.k, r.v]));
const iso = (s: unknown) => (s ? new Date(Number(s) * 1000).toISOString() : null);

const report = {
  now: iso(now),
  started_at: iso(meta.started_at),
  heartbeat: iso(meta.heartbeat),
  pools: one("SELECT COUNT(*) AS total, SUM(discovered_at >= ?) AS last_hour, SUM(discovered_at >= ?) AS last_24h FROM pools", now - 3600, now - 86400),
  pools_by_dex: all("SELECT dex, COUNT(*) AS n FROM pools GROUP BY dex ORDER BY n DESC"),
  discovery_polls: one("SELECT COUNT(*) AS polls, SUM(n) AS seen, SUM(fresh) AS fresh, MAX(ts) AS last FROM polls"),
  snapshots: all("SELECT checkpoint, source, status, COUNT(*) AS n, MAX(taken_at - due_at) AS max_late_s FROM snapshots GROUP BY checkpoint, source, status ORDER BY checkpoint, source"),
  calls_per_day: all("SELECT * FROM calls_per_day ORDER BY day, endpoint"),
  calls_last_hour: one("SELECT COUNT(*) AS n FROM api_calls WHERE ts >= ?", now - 3600),
};
console.log(JSON.stringify(report, null, 1));
