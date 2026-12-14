import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Sends the exported record (site/data/) to the hosted site: reads its manifest, uploads the files that differ, with
// the summary and ledger last so a reader never sees a ledger that names a file the host does not have yet, then
// removes what the export no longer has. Usage: ACTUARY_SYNC_TOKEN=... node scripts/push-public.ts https://host

const target = (process.argv[2] ?? process.env.ACTUARY_HOST ?? "").replace(/\/$/, "");
const token = process.env.ACTUARY_SYNC_TOKEN ?? "";
if (!target || !token) throw new Error("usage: ACTUARY_SYNC_TOKEN=... node scripts/push-public.ts https://host");
const root = process.env.ACTUARY_DATA ?? fileURLToPath(new URL("../site/data/", import.meta.url));
const auth = { authorization: "Bearer " + token };

const walk = (dir: string, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), prefix + e.name + "/") : e.name.endsWith(".json") ? [prefix + e.name] : []));

async function call(path: string, init: RequestInit = {}, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(target + path, { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(60_000) });
      if (r.ok) return r.json() as Promise<any>;
      if (r.status < 500 || i === tries) throw new Error(`${init.method ?? "GET"} ${path.split("?")[0]} answered ${r.status}`);
    } catch (e) {
      if (i === tries || String(e).includes("answered")) throw e;
    }
    await new Promise((r) => setTimeout(r, 2000 * i));
  }
}

const local = new Map(walk(root).map((f) => [f, readFileSync(join(root, f))]));
const remote = (await call("/_sync/manifest")).files as Record<string, string>;
const last = (f: string) => (f === "ledger.json" ? 2 : f === "summary.json" ? 1 : 0);
const changed = [...local].filter(([f, b]) => remote[f] !== createHash("sha256").update(b).digest("hex")).sort((a, b) => last(a[0]) - last(b[0]));
const upload = ([f, b]: [string, Buffer]) => call("/_sync/file?path=" + encodeURIComponent(f), { method: "PUT", body: b });
const bulk = changed.filter(([f]) => !last(f));
for (let i = 0; i < bulk.length; i += 8) await Promise.all(bulk.slice(i, i + 8).map(upload));
for (const entry of changed.filter(([f]) => last(f))) await upload(entry);
const pruned = (await call("/_sync/prune", { method: "POST", body: JSON.stringify({ keep: [...local.keys()] }) })).removed;
console.log(JSON.stringify({ t: new Date().toISOString(), msg: "public record pushed", files: local.size, uploaded: changed.length, removed: pruned }));
