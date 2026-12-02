import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDb(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 10000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS pools (
      pool TEXT PRIMARY KEY,
      mint TEXT NOT NULL,
      base_mint TEXT,
      quote_mint TEXT,
      dex TEXT,
      name TEXT,
      symbol TEXT,
      created_at INTEGER NOT NULL,
      discovered_at INTEGER NOT NULL,
      poll_id INTEGER,
      cohort TEXT NOT NULL DEFAULT 'birth'
    );
    CREATE INDEX IF NOT EXISTS pools_created ON pools(created_at);
    CREATE INDEX IF NOT EXISTS pools_mint ON pools(mint);

    CREATE TABLE IF NOT EXISTS snapshots (
      pool TEXT NOT NULL,
      checkpoint TEXT NOT NULL,
      source TEXT NOT NULL,
      due_at INTEGER NOT NULL,
      taken_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      data TEXT,
      PRIMARY KEY (pool, checkpoint, source)
    );
    CREATE INDEX IF NOT EXISTS snapshots_taken ON snapshots(taken_at);

    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      pages TEXT NOT NULL,
      n INTEGER NOT NULL,
      fresh INTEGER NOT NULL,
      newest_created INTEGER,
      oldest_created INTEGER
    );

    CREATE TABLE IF NOT EXISTS api_calls (
      id INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      day TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      path TEXT NOT NULL,
      status INTEGER NOT NULL,
      ms INTEGER NOT NULL,
      attempt INTEGER NOT NULL,
      error TEXT
    );
    CREATE INDEX IF NOT EXISTS api_calls_day ON api_calls(day);

    CREATE VIEW IF NOT EXISTS calls_per_day AS
      SELECT day, endpoint, COUNT(*) AS calls,
             SUM(status = 200) AS ok, SUM(status = 429) AS rate_limited,
             SUM(status <> 200 AND status <> 429) AS failed
      FROM api_calls GROUP BY day, endpoint;

    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS creations (
      pool TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      sig TEXT,
      slot INTEGER,
      block_time INTEGER,
      tries INTEGER NOT NULL DEFAULT 0,
      checked_at INTEGER NOT NULL
    );
  `);
  const poolCols = (db.prepare("PRAGMA table_info(pools)").all() as { name: string }[]).map((c) => c.name);
  if (!poolCols.includes("cohort")) db.exec("ALTER TABLE pools ADD COLUMN cohort TEXT NOT NULL DEFAULT 'birth'");
  return db;
}

export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
