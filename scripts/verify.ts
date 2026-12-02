import { readFileSync } from "node:fs";
import { verifyBatch } from "../site/actuary-verify.js";

const data = new URL("../site/data/", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, data), "utf8"));
const ledger = read("ledger.json");
const ids = process.argv[2] && process.argv[2] !== "all" ? [Number(process.argv[2])] : ledger.batches.map((b: any) => b.batch_id);
let failed = 0;
for (const id of ids) {
  const file = read(`batches/${id}.json`);
  const { checks } = await verifyBatch(file, read(`models/${file.model_hash}.json`), process.env.ACTUARY_RPC_URL ?? ledger.rpc);
  const bad = checks.filter((c: any) => !c.ok);
  failed += bad.length ? 1 : 0;
  console.log(`batch ${id}: ${checks.length - bad.length}/${checks.length} checks pass`);
  for (const c of checks) if (!c.ok || ids.length === 1) console.log(`  ${c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`);
}
process.exitCode = failed ? 1 : 0;
