// Checks The Actuary's forecasts against Solana devnet. Plain JavaScript, so the same file runs in a browser
// and in Node 24: canonical JSON, the Merkle tree, the model, and the on-chain Batch account layout.

const enc = new TextEncoder();

export function canonical(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isInteger(value)) throw new Error(`non-integer number in canonical JSON: ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
    .join(",")}}`;
}

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    s = "1" + s;
  }
  return s;
}

export async function sha256(...parts) {
  const chunks = parts.map((p) => (typeof p === "string" ? enc.encode(p) : p));
  const all = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return new Uint8Array(await crypto.subtle.digest("SHA-256", all));
}

export const leafHash = (leaf) => sha256(Uint8Array.of(0), leaf);

const compare = (a, b) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
};
const nodeHash = (a, b) => (compare(a, b) <= 0 ? sha256(Uint8Array.of(1), a, b) : sha256(Uint8Array.of(1), b, a));

export async function treeLevels(leafHashes) {
  const levels = [leafHashes];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? await nodeHash(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return levels;
}

export function proofFor(levels, index) {
  const proof = [];
  for (let l = 0; l < levels.length - 1; l++) {
    if ((index ^ 1) < levels[l].length) proof.push(levels[l][index ^ 1]);
    index >>= 1;
  }
  return proof;
}

export async function rootFromProof(leaf, proof) {
  let acc = leaf;
  for (const p of proof) acc = await nodeHash(acc, p);
  return acc;
}

export const FEATURES = [
  "bias",
  "traded_m5",
  "traded_m15",
  "traded_m30",
  "vol_first_hour_ge_1k",
  "vol_first_hour_ge_10k",
  "vol_first_hour_ge_100k",
];

export const vector = (x) => [
  1,
  x.traded_m5,
  x.traded_m15,
  x.traded_m30,
  x.vol_first_hour_usd >= 1e3 ? 1 : 0,
  x.vol_first_hour_usd >= 1e4 ? 1 : 0,
  x.vol_first_hour_usd >= 1e5 ? 1 : 0,
];

export function predict(model, horizon, x) {
  const coef = model.horizons[horizon].coefE6;
  const z = vector(x).reduce((s, xi, i) => s + (xi * coef[i]) / 1e6, 0);
  return 1 / (1 + Math.exp(-z));
}

export const toBasisPoints = (p) => Math.min(9999, Math.max(1, Math.round(p * 10000)));

export function forecastFromInputs(model, inputs) {
  const p24 = toBasisPoints(predict(model, "h24", inputs));
  return { p24_bp: p24, p72_bp: Math.min(p24, toBasisPoints(predict(model, "h72", inputs))) };
}

export const modelHash = async (model) => hex(await sha256(canonical(model)));

const BATCH_DISCRIMINATOR = [156, 194, 70, 44, 22, 88, 137, 44];

export async function getAccount(rpcUrl, address) {
  const r = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64", commitment: "confirmed" }] }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  const v = j.result?.value;
  if (!v) return null;
  return { owner: v.owner, data: Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)) };
}

export function decodeBatch(d) {
  if (!BATCH_DISCRIMINATOR.every((x, i) => d[i] === x)) throw new Error("not a Batch account");
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const resolution = (o) => ({
    outcomesRoot: hex(d.subarray(o, o + 32)),
    resolved: v.getUint32(o + 32, true),
    survived: v.getUint32(o + 36, true),
    brierE6: v.getUint32(o + 40, true),
    resolvedAt: Number(v.getBigInt64(o + 44, true)),
  });
  return {
    ledger: base58(d.subarray(8, 40)),
    batchId: Number(v.getBigUint64(40, true)),
    root: hex(d.subarray(48, 80)),
    modelHash: hex(d.subarray(80, 112)),
    count: v.getUint32(112, true),
    windowStart: Number(v.getBigInt64(116, true)),
    windowEnd: Number(v.getBigInt64(124, true)),
    committedAt: Number(v.getBigInt64(132, true)),
    committedSlot: Number(v.getBigUint64(140, true)),
    resolutions: { 24: resolution(148), 72: resolution(200) },
  };
}

// Checks one published batch file against the chain: every leaf is canonical, the leaves hash to the root
// stored in the program-owned Batch account, and every forecast follows from its inputs under the model
// whose hash the batch carries. Returns the checks and the decoded account.
export async function verifyBatch(file, model, rpcUrl) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  const leaves = file.leaves.map((s) => JSON.parse(s));
  check("every leaf is canonical JSON", file.leaves.every((s, i) => canonical(leaves[i]) === s));
  const hashes = await Promise.all(file.leaves.map(leafHash));
  const levels = await treeLevels(hashes);
  const root = hex(levels[levels.length - 1][0]);
  check("leaves hash to the published root", root === file.root, root);
  const acc = await getAccount(rpcUrl, file.address);
  check("batch account exists on chain", acc !== null, file.address);
  if (!acc) return { checks, account: null, levels };
  check("account is owned by The Actuary program", acc.owner === file.program, acc.owner);
  const b = decodeBatch(acc.data);
  check("account belongs to the published ledger and batch number", b.ledger === file.ledger && b.batchId === file.batch_id, `${b.ledger} #${b.batchId}`);
  check("on-chain root matches the leaves", b.root === root, b.root);
  check("on-chain count matches the leaves", b.count === file.leaves.length, String(b.count));
  const mh = await modelHash(model);
  check("model file hashes to the on-chain model hash", mh === b.modelHash, mh);
  check("every leaf names that model", leaves.every((l) => l.model === b.modelHash));
  const wrong = leaves.filter((l) => {
    const f = forecastFromInputs(model, l.inputs);
    return f.p24_bp !== l.p24_bp || f.p72_bp !== l.p72_bp;
  });
  check("every forecast follows from its inputs under the model", wrong.length === 0, wrong.length ? `${wrong.length} differ` : "");
  const earliest = Math.min(...leaves.map((l) => l.created_at));
  const lead = earliest + 23 * 3600 - b.committedAt;
  check("committed before any 24-hour outcome window opened", lead > 0, `${(lead / 3600).toFixed(1)} h before the first window`);
  for (const h of [24, 72]) {
    const r = file.resolutions?.[h];
    if (!r) continue;
    const oh = await Promise.all(r.leaves.map(leafHash));
    const sorted = [...oh].sort(compare);
    const oroot = sorted.length ? hex((await treeLevels(sorted)).pop()[0]) : "00".repeat(32);
    check(`${h}-hour outcomes hash to the on-chain outcomes root`, oroot === b.resolutions[h].outcomesRoot, oroot);
  }
  return { checks, account: b, levels };
}
