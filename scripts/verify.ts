import { readFileSync } from "node:fs";
import { DEVNET_RPC, MAINNET_RPC, verifyBatch, verifyRecord } from "../site/actuary-verify.js";

// npm run verify -- [all | <batch number>] [--rpc <url>] [--mainnet-rpc <url>] [--launches <count>] [--data <directory or URL>]
// Checks the published record against Solana: the ledger on devnet, and every pool's creation transaction on mainnet,
// or --launches of them picked at random from each batch.
// The RPCs default to the public devnet and mainnet endpoints and the data to this repository's site/data/; pass the
// site's data/ URL to check what the site serves.
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const rpc = option("rpc") ?? DEVNET_RPC;
const mainnetRpc = option("mainnet-rpc") ?? MAINNET_RPC;
const launchesArg = option("launches") ?? "all";
const launches = launchesArg === "all" ? "all" : Number(launchesArg);
if (launches !== "all" && !(Number.isInteger(launches) && launches > 0)) throw new Error("--launches takes a positive whole number or all");
const dataArg = option("data");
const base = dataArg ? new URL(dataArg.endsWith("/") ? dataArg : `${dataArg}/`, `file://${process.cwd()}/`) : new URL("../site/data/", import.meta.url);
const read = async (path: string) => {
  const url = new URL(path, base);
  if (url.protocol === "file:") return JSON.parse(readFileSync(url, "utf8"));
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
};
const line = (c: any) => `  ${c.ok === null ? "note" : c.ok ? "ok  " : "FAIL"} ${c.name}${c.detail ? ` (${c.detail})` : ""}`;
console.log(`Checking ${base.href} against ${rpc} and ${mainnetRpc}`);
const target = args[0] ?? "all";
let checks: any[];
if (target !== "all") {
  const file = await read(`batches/${Number(target)}.json`);
  checks = (await verifyBatch(file, await read(`models/${file.model_hash}.json`), { rpc, mainnetRpc, launches })).checks;
} else {
  const ledger = await read("ledger.json").catch(() => ({ batches: [] }));
  checks = (
    await verifyRecord({
      loadBatch: (id: number) => read(`batches/${id}.json`),
      loadModel: (hash: string) => read(`models/${hash}.json`),
      listed: ledger.batches.map((b: any) => b.batch_id),
      summary: await read("summary.json").catch(() => null),
      rpc,
      mainnetRpc,
      launches,
      onBatch: (b: any) => {
        const bad = b.checks.filter((c: any) => c.ok === false);
        console.log(`batch ${b.id}: ${bad.length ? `${bad.length} checks fail` : "all checks pass"}`);
        for (const c of bad) console.log(line(c));
      },
    })
  ).checks;
  console.log("whole record:");
}
for (const c of checks) console.log(line(c));
process.exitCode = checks.every((c: any) => c.ok !== false) ? 0 : 1;
