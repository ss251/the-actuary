import { Chain } from "../src/chain.ts";
import { config } from "../src/config.ts";
import { sha256 } from "../src/merkle.ts";

if (config.cluster !== "localnet") throw new Error("chain-smoke runs on localnet only");
const chain = new Chain();
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`, ok ? "" : JSON.stringify(detail));
  if (!ok) process.exitCode = 1;
};
const refused = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
};

await chain.initLedger();
let ledger = await chain.getLedger();
check("ledger starts empty", ledger?.batchCount === 0 && ledger?.modelCount === 0, ledger);
const model = sha256("smoke-model");
await chain.registerModel(model, "smoke");
check("model registered", await chain.modelRegistered(model));
check("model count is 1", (await chain.getLedger())?.modelCount === 1);

const now = Math.floor(Date.now() / 1000);
const root = sha256("forecast-root");
const windowStart = now - 80 * 3600;
const windowEnd = now - 79 * 3600;
await chain.commitBatch(0, model, root, 7, windowStart, windowEnd);
const b = await chain.getBatch(0);
check(
  "batch decodes",
  !!b && b.batchId === 0 && b.root.equals(root) && b.modelHash.equals(model) && b.count === 7 &&
    b.windowStart === windowStart && b.windowEnd === windowEnd && Math.abs(b.committedAt - now) < 300 && b.committedSlot > 0,
  b,
);
check("batch count is 1", (await chain.getLedger())?.batchCount === 1);
check("future window refused", await refused(() => chain.commitBatch(1, model, root, 3, now, now + 3600)));

const o24 = sha256("outcomes-24");
const o72 = sha256("outcomes-72");
await chain.resolveBatch(0, 24, o24, 6, 2, 123456);
await chain.resolveBatch(0, 72, o72, 5, 1, 65432);
const r = (await chain.getBatch(0))!.resolutions;
check("24h resolution decodes", r[0].outcomesRoot.equals(o24) && r[0].resolved === 6 && r[0].survived === 2 && r[0].brierE6 === 123456 && r[0].resolvedAt > 0, r[0]);
check("72h resolution decodes", r[1].outcomesRoot.equals(o72) && r[1].resolved === 5 && r[1].survived === 1 && r[1].brierE6 === 65432 && r[1].resolvedAt > 0, r[1]);
check("second 24h resolution refused", await refused(() => chain.resolveBatch(0, 24, o24, 6, 2, 1)));
