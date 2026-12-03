// Checks The Actuary's public record against Solana. Plain JavaScript, so the same file runs in a browser and in
// Node 24: canonical JSON, the Merkle tree, the model, and the on-chain account and transaction layouts. The program,
// ledger and authority are pinned below and never read from the files being checked; the RPC endpoint is the reader's.

const enc = new TextEncoder();

export const PINNED = {
  program: "DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob",
  authority: "Enj5TKcvWtuSX4vaQTjqJT36JAv7UFBmVJjyf2Sc4S7r",
  ledger: "r71NkzWNp68nKF1YCt5ja4WoHcub9tgmhqmsYy7QYUj",
};
export const DEVNET_RPC = "https://api.devnet.solana.com";
export const MAINNET_RPC = "https://api.mainnet-beta.solana.com";
export const BROWSER_MAINNET_RPC = "https://solana-rpc.publicnode.com";
export const ARCHIVE_RPC = "https://solana-mainnet.gateway.tatum.io";
export const ARCHIVE_PER_MINUTE = 5;
const MAINNET_GAP_MS = 1100;
export const HORIZONS = [24, 72];
export const EDGES_BP = [0, 50, 100, 200, 500, 1000, 2000, 3500, 5000, 10001];
const LOADER = "BPFLoaderUpgradeab1e11111111111111111111111";
const LEDGER_DISCRIMINATOR = [43, 41, 21, 213, 180, 176, 95, 32];
const BATCH_DISCRIMINATOR = [156, 194, 70, 44, 22, 88, 137, 44];
const COMMIT_DISCRIMINATOR = [27, 234, 100, 224, 134, 31, 168, 142];

export function canonical(value) {
  if (value === undefined) throw new Error("undefined in canonical JSON");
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

export function unbase58(s) {
  let n = 0n;
  for (const c of s) {
    const d = B58.indexOf(c);
    if (d < 0) throw new Error(`not base58: ${s}`);
    n = n * 58n + BigInt(d);
  }
  const out = [];
  for (; n > 0n; n >>= 8n) out.unshift(Number(n & 255n));
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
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

const P = 2n ** 255n - 19n;
const powMod = (b, e) => {
  let r = 1n;
  for (b %= P; e > 0n; e >>= 1n, b = (b * b) % P) if (e & 1n) r = (r * b) % P;
  return r;
};
const D = ((P - 121665n) * powMod(121666n, P - 2n)) % P;

function onCurve(bytes) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? bytes[i] & 0x7f : bytes[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const x2 = (((y2 - 1n + P) % P) * powMod((D * y2 + 1n) % P, P - 2n)) % P;
  return x2 === 0n ? (bytes[31] & 0x80) === 0 : powMod(x2, (P - 1n) / 2n) === 1n;
}

export async function findPda(seeds, program) {
  const id = unbase58(program);
  for (let bump = 255; bump >= 0; bump--) {
    const h = await sha256(...seeds, Uint8Array.of(bump), id, "ProgramDerivedAddress");
    if (!onCurve(h)) return base58(h);
  }
  throw new Error("no program address");
}

const u64le = (n) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
  return b;
};
export const ledgerAddress = (anchors = PINNED) => findPda([enc.encode("ledger"), unbase58(anchors.authority)], anchors.program);
export const batchAddress = (id, anchors = PINNED) => findPda([enc.encode("batch"), unbase58(anchors.ledger), u64le(id)], anchors.program);

async function rpc(url, method, params, retries = 6) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await r.json().catch(() => null);
    const busy = r.status === 429 || /too many requests/i.test(j?.error?.message ?? "");
    if (busy && attempt < retries) {
      await new Promise((ok) => setTimeout(ok, 500 * 2 ** attempt));
      continue;
    }
    if (j?.error) throw Object.assign(new Error(`${method}: ${j.error.message ?? j.error}`), { busy });
    if (!r.ok || j?.result === undefined) throw Object.assign(new Error(`${method}: HTTP ${r.status}${typeof j?.message === "string" ? ` (${j.message.slice(0, 80)})` : ""}`), { busy });
    return j.result;
  }
}

async function each(items, width, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

function pick(items, k) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

const utc = (time) => `${new Date(time * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;

// The time from which an RPC keeps every transaction: 0 when it keeps them all, null when it cannot say. It reads the
// block 18,000 slots (about an hour at mainnet's current pace) after the first one the RPC reports, because blocks at
// that slot are often already being cleaned up, and the nodes behind one address disagree on it by minutes.
const firstKept = new Map();
const historyStart = (rpcUrl) => {
  const hit = firstKept.get(rpcUrl);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.since;
  const since = rpc(rpcUrl, "getFirstAvailableBlock", [])
    .then(async (slot) => {
      if (!slot) return 0;
      for (const ahead of [18000, 18001, 36000, 36001]) {
        const time = await rpc(rpcUrl, "getBlockTime", [slot + ahead]).catch(() => null);
        if (time) return time;
      }
      return null;
    })
    .catch(() => null);
  firstKept.set(rpcUrl, { at: Date.now(), since });
  return since;
};

// Takes one of the archive's reads for this minute; the count is shared by every tab through localStorage where there is one.
let archiveReads = [];
const archiveSlot = () => {
  const now = Date.now();
  try {
    const saved = JSON.parse(globalThis.localStorage.getItem("actuary.archiveReads"));
    if (Array.isArray(saved)) archiveReads = saved;
  } catch {}
  archiveReads = archiveReads.filter((t) => now - t < 61_000);
  if (archiveReads.length >= ARCHIVE_PER_MINUTE) return false;
  archiveReads.push(now);
  try {
    globalThis.localStorage.setItem("actuary.archiveReads", JSON.stringify(archiveReads));
  } catch {}
  return true;
};

// Reads a leaf's created_sig from mainnet and returns why it does not back the leaf's launch time, or null when it
// does: the transaction succeeded, took the pool account from no balance to a balance (it created the account), and
// its block time is the leaf's created_at. It throws instead when the transaction is missing and the RPC cannot say
// whether it exists: the launch is older than the blocks the RPC keeps, or the RPC cannot say which those are. An
// archival RPC keeps every block, so a transaction missing there is missing. Retries are for refused reads.
const NO_TX = "no such transaction on mainnet";
export async function launchProblem(rpcUrl, leaf, { archival = false, retries = 6 } = {}) {
  if (typeof leaf.created_sig !== "string") return "the leaf names no creation transaction";
  const t = await rpc(rpcUrl, "getTransaction", [leaf.created_sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }], retries);
  if (!t) {
    const since = archival ? 0 : await historyStart(rpcUrl);
    if (since === null) throw new Error("it has no record of the transaction and cannot say how far back it keeps them");
    if (leaf.created_at < since) throw Object.assign(new Error(`it keeps transactions only from about ${utc(since)}`), { beforeHistory: true });
    return NO_TX;
  }
  if (t.meta?.err) return "the transaction failed";
  const keys = [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])];
  const i = keys.indexOf(leaf.pool);
  if (i < 0 || t.meta.preBalances[i] !== 0 || !(t.meta.postBalances[i] > 0)) return "the transaction did not create the pool account";
  if (t.blockTime !== leaf.created_at) return `the pool was created at ${t.blockTime}, not ${leaf.created_at}`;
  return null;
}

export async function getAccount(rpcUrl, address, dataSlice) {
  const v = (await rpc(rpcUrl, "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed", ...(dataSlice ? { dataSlice } : {}) }])).value;
  if (!v) return null;
  return { owner: v.owner, data: Uint8Array.from(atob(v.data[0]), (c) => c.charCodeAt(0)) };
}

const view = (d) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const startsWith = (d, prefix) => d.length >= prefix.length && prefix.every((x, i) => d[i] === x);

export function decodeLedger(d) {
  if (!startsWith(d, LEDGER_DISCRIMINATOR)) return null;
  const v = view(d);
  return { authority: base58(d.subarray(8, 40)), batchCount: Number(v.getBigUint64(40, true)), modelCount: v.getUint32(48, true) };
}

export function decodeBatch(d) {
  if (!startsWith(d, BATCH_DISCRIMINATOR)) return null;
  const v = view(d);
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

export async function programState(rpcUrl, program = PINNED.program) {
  const p = await getAccount(rpcUrl, program);
  if (!p || p.owner !== LOADER || view(p.data).getUint32(0, true) !== 2) throw new Error(`${program} is not a program of the upgradeable loader`);
  const programData = base58(p.data.subarray(4, 36));
  const pd = await getAccount(rpcUrl, programData, { offset: 0, length: 45 });
  if (!pd || view(pd.data).getUint32(0, true) !== 3) throw new Error(`${programData} is not the program's data account`);
  return { programData, deploySlot: Number(view(pd.data).getBigUint64(4, true)), authority: pd.data[12] === 1 ? base58(pd.data.subarray(13, 45)) : null };
}

export async function commitTransaction(rpcUrl, address, slot, anchors = PINNED) {
  const sigs = await rpc(rpcUrl, "getSignaturesForAddress", [address, { limit: 1000, commitment: "confirmed" }]);
  for (const s of sigs.filter((x) => x.slot === slot && !x.err)) {
    const t = await rpc(rpcUrl, "getTransaction", [s.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
    if (!t || t.meta?.err) continue;
    const keys = [...t.transaction.message.accountKeys, ...(t.meta?.loadedAddresses?.writable ?? []), ...(t.meta?.loadedAddresses?.readonly ?? [])];
    for (const ix of t.transaction.message.instructions) {
      const data = unbase58(ix.data);
      const [authority, ledger, , batch] = ix.accounts.map((i) => keys[i]);
      if (keys[ix.programIdIndex] !== anchors.program || !startsWith(data, COMMIT_DISCRIMINATOR) || data.length < 60 || batch !== address) continue;
      const v = view(data);
      return { signature: s.signature, slot: t.slot, authority, ledger, root: hex(data.subarray(8, 40)), count: v.getUint32(40, true), windowStart: Number(v.getBigInt64(44, true)), windowEnd: Number(v.getBigInt64(52, true)) };
    }
  }
  return null;
}

export function scoreOutcomes(outcomes, forecasts, h) {
  let resolved = 0;
  let survived = 0;
  let squares = 0;
  for (const o of outcomes) {
    if (o.status !== "alive" && o.status !== "dead") continue;
    const alive = o.status === "alive" ? 1 : 0;
    resolved++;
    survived += alive;
    squares += (forecasts.get(o.pool)[h === 24 ? "p24_bp" : "p72_bp"] - 10000 * alive) ** 2;
  }
  return { resolved, survived, brierE6: resolved ? Math.round(squares / resolved / 100) : 0 };
}

export function scoreboard(entries) {
  const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
  return {
    n: entries.length,
    alive: sum(entries, (e) => e.alive),
    brier: entries.length ? sum(entries, (e) => (e.p - 10000 * e.alive) ** 2) / entries.length / 1e8 : null,
    bins: EDGES_BP.slice(0, -1).map((lo, k) => {
      const members = entries.filter((e) => e.p >= lo && e.p < EDGES_BP[k + 1]);
      return { k, n: members.length, alive: sum(members, (e) => e.alive) };
    }),
  };
}

export function scoreEntries(file, h) {
  const forecasts = new Map(file.leaves.map((s) => JSON.parse(s)).map((l) => [l.pool, l]));
  return (file.resolutions?.[h]?.leaves ?? [])
    .map((s) => JSON.parse(s))
    .filter((o) => o.status === "alive" || o.status === "dead")
    .map((o) => ({ p: forecasts.get(o.pool)[h === 24 ? "p24_bp" : "p72_bp"], alive: o.status === "alive" ? 1 : 0 }));
}

// Seconds from a batch's commit to the opening of its first 24-hour outcome window, the hour before its earliest launch
// turns 24 hours old. A batch passes only when the commit came first, so this is positive.
export const firstWindowLead = (leaves, committedAt) => Math.min(...leaves.map((l) => l.created_at)) + 23 * 3600 - committedAt;

// Checks one published batch file against the chain: the file names the pinned program and ledger, its leaves are
// canonical and hash to the root in the Batch account derived from the ledger and batch number, the program has not
// been redeployed since the commit and the commit transaction carries the same root, every forecast follows from its
// inputs under the committed model and falls inside the committed window, every launch time is the block time of the
// pool's creation transaction on mainnet (all of them, or `launches` picked at random, read a little under one a second,
// a pace even Solana's own public endpoint answers), and every recorded outcome follows from one outcome record
// per forecast. A creation transaction that cannot be read fails the launch check rather than the whole run. With an
// archiveRpc, a pool created before the blocks mainnetRpc keeps, or one mainnetRpc has no record of or cannot read, is
// read from the archive instead, at most ARCHIVE_PER_MINUTE a minute. Pools past that limit, or that the archive does not
// answer, are left unread and the check says how many; when none could be read, the launch check is a note, not a pass.
export async function verifyBatch(file, model, { rpc: rpcUrl = DEVNET_RPC, mainnetRpc = MAINNET_RPC, archiveRpc = null, launches = "all", onLaunch = () => {}, anchors = PINNED, program = null } = {}) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  const note = (name, detail = "") => checks.push({ name, ok: null, detail });
  check("the file names The Actuary's program and ledger", file.program === anchors.program && file.ledger === anchors.ledger, `${file.program} / ${file.ledger}`);
  const leaves = file.leaves.map((s) => JSON.parse(s));
  check("every leaf is canonical JSON", file.leaves.every((s, i) => canonical(leaves[i]) === s));
  const hashes = await Promise.all(file.leaves.map(leafHash));
  const levels = await treeLevels(hashes);
  const root = hashes.length ? hex(levels[levels.length - 1][0]) : "";
  check("leaves hash to the published root", hashes.length && root === file.root, root);
  check("each pool appears once in this batch", new Set(leaves.map((l) => l.pool)).size === leaves.length);
  if (!Number.isSafeInteger(file.batch_id) || file.batch_id < 0) {
    check("the batch number is a whole number", false, String(file.batch_id));
    return { checks, account: null, levels };
  }
  const address = await batchAddress(file.batch_id, anchors);
  const acc = await getAccount(rpcUrl, address);
  const b = acc && acc.owner === anchors.program ? decodeBatch(acc.data) : null;
  check("a Batch account of The Actuary program exists at the address derived from the ledger and batch number", b !== null, address);
  if (!b) return { checks, account: null, levels, address };
  check("the account belongs to this ledger and batch number", b.ledger === anchors.ledger && b.batchId === file.batch_id, `${b.ledger} #${b.batchId}`);
  check("on-chain root matches the leaves", b.root === root, b.root);
  check("on-chain count matches the leaves", b.count === file.leaves.length, String(b.count));
  const prog = program ?? (await programState(rpcUrl, anchors.program));
  note(prog.authority ? `the program can still be upgraded, by ${prog.authority}` : "the program can no longer be upgraded", `last deployed in slot ${prog.deploySlot}`);
  check("the program has not been redeployed since this batch was committed", b.committedSlot > prog.deploySlot, `committed in slot ${b.committedSlot}, program last deployed in slot ${prog.deploySlot}`);
  const tx = await commitTransaction(rpcUrl, address, b.committedSlot, anchors);
  check(
    "the commit transaction carries the same root, count and window",
    tx && tx.root === b.root && tx.count === b.count && tx.windowStart === b.windowStart && tx.windowEnd === b.windowEnd && tx.ledger === anchors.ledger && tx.authority === anchors.authority && (!file.sig || file.sig === tx.signature),
    tx ? tx.signature : `no commit transaction for this account in slot ${b.committedSlot}`,
  );
  const mh = await modelHash(model);
  check("model file hashes to the on-chain model hash", mh === b.modelHash, mh);
  check("every leaf names that model", leaves.every((l) => l.model === b.modelHash));
  const wrong = leaves.filter((l) => {
    const f = forecastFromInputs(model, l.inputs);
    return f.p24_bp !== l.p24_bp || f.p72_bp !== l.p72_bp;
  });
  check("every forecast follows from its inputs under the model", wrong.length === 0, wrong.length ? `${wrong.length} differ` : "");
  const outside = leaves.filter((l) => !(b.windowStart <= l.forecast_at && l.forecast_at <= b.windowEnd));
  check(
    "every forecast was made inside the committed window, which closed before the commit",
    outside.length === 0 && b.windowEnd <= b.committedAt && file.window_start === b.windowStart && file.window_end === b.windowEnd && file.committed_at === b.committedAt && file.committed_slot === b.committedSlot,
    outside.length ? `${outside.length} outside` : "",
  );
  const unnamed = leaves.filter((l) => typeof l.created_sig !== "string").length;
  const sampled = launches === "all" ? leaves : pick(leaves, launches);
  const since = archiveRpc && !unnamed ? await historyStart(mainnetRpc) : 0;
  const wrongLaunch = [];
  const unread = [];
  const readFrom = new Map();
  let launchesRead = 0;
  let skipped = 0;
  let archiveError = null;
  let nextAt = 0;
  const readLaunch = (url, l, options) => launchProblem(url, l, options).then((why) => ({ url, why }), (error) => ({ url, error }));
  if (!unnamed)
    await each(sampled, 2, async (l) => {
      let r = null;
      if (!(l.created_at < (since ?? 0))) {
        const wait = nextAt - Date.now();
        nextAt = Math.max(nextAt, Date.now()) + MAINNET_GAP_MS;
        if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
        r = await readLaunch(mainnetRpc, l);
      }
      if (archiveRpc && (!r || r.error || r.why === NO_TX)) {
        if (!archiveSlot()) return void skipped++;
        r = await readLaunch(archiveRpc, l, { archival: true, retries: 0 });
        if (r.error) {
          archiveError = r.error;
          return void skipped++;
        }
      }
      if (r.error) unread.push(Object.assign(r.error, { url: r.url }));
      else if (r.why) wrongLaunch.push(`${l.pool}: ${r.why}`);
      readFrom.set(r.url, (readFrom.get(r.url) ?? 0) + 1);
      onLaunch(++launchesRead, sampled.length);
    });
  const read = sampled.length - skipped;
  if (!unnamed && read === 0 && skipped)
    checks.push({
      name: "launch times not checked in this browser",
      ok: null,
      unchecked: true,
      detail: `the ${skipped} pools picked need the archive at ${archiveRpc}${since ? `, as ${mainnetRpc} keeps blocks only from about ${utc(since)}` : ""}, which answers ${ARCHIVE_PER_MINUTE} reads a minute without a key${archiveError ? ` and said "${archiveError.message}"` : ""}; try again in a minute, or run npm run verify, which reads every one`,
    });
  else
    check(
      read === leaves.length ? "every launch time is the block time of the transaction that created the pool on mainnet" : `the launch times of ${read} pools picked at random match the transactions that created them on mainnet`,
      !unnamed && wrongLaunch.length === 0 && unread.length === 0,
      unnamed
        ? `${unnamed} of ${leaves.length} leaves name no creation transaction`
        : wrongLaunch.length
          ? `${wrongLaunch.length} of ${read} do not: ${wrongLaunch.slice(0, 2).join("; ")}`
          : unread.length
            ? `${unread.length} of ${read} could not be read from ${unread[0].url} (${unread[0].message}); ${unread.every((e) => e.beforeHistory) ? "use an archival mainnet RPC, such as the one npm run verify reads by default" : "try again later or use another mainnet RPC"}`
            : [...readFrom].map(([u, n]) => `${n} read from ${u}`).join(", ") + (skipped ? `; ${skipped} more picked were left unread, as the archive answers ${ARCHIVE_PER_MINUTE} reads a minute without a key${archiveError ? ` and said "${archiveError.message}"` : ""}` : ""),
    );
  const lead = firstWindowLead(leaves, b.committedAt);
  check("committed before any 24-hour outcome window opened", lead > 0, lead > 0 ? `${(lead / 3600).toFixed(1)} h before the first window` : `${(-lead / 3600).toFixed(1)} h after the first window opened`);
  const forecasts = new Map(leaves.map((l) => [l.pool, l]));
  for (const h of HORIZONS) {
    const onChain = b.resolutions[h];
    const r = file.resolutions?.[h];
    if (!onChain.resolvedAt && !r) continue;
    if (!onChain.resolvedAt || !r) {
      check(`${h}-hour outcomes are published exactly when they are recorded on chain`, false, onChain.resolvedAt ? "recorded on chain, missing from the file" : "in the file, not on chain");
      continue;
    }
    const outs = r.leaves.map((s) => JSON.parse(s));
    check(`${h}-hour outcome records are canonical JSON`, r.leaves.every((s, i) => canonical(outs[i]) === s));
    const sorted = (await Promise.all(r.leaves.map(leafHash))).sort(compare);
    const oroot = sorted.length ? hex((await treeLevels(sorted)).pop()[0]) : "00".repeat(32);
    check(`${h}-hour outcomes hash to the on-chain outcomes root`, oroot === onChain.outcomesRoot, oroot);
    const pools = outs.map((o) => o.pool);
    check(
      `${h}-hour outcomes hold one record for each forecast in the batch`,
      outs.every((o) => o.horizon === h && ["alive", "dead", "unresolved"].includes(o.status)) && pools.length === leaves.length && new Set(pools).size === pools.length && pools.every((p) => forecasts.has(p)),
      `${outs.length} records for ${leaves.length} forecasts`,
    );
    const known = outs.filter((o) => forecasts.has(o.pool));
    const s = scoreOutcomes(known, forecasts, h);
    check(
      `${h}-hour counts and Brier score follow from the records`,
      [onChain, { resolved: r.resolved, survived: r.survived, brierE6: r.brier_e6 }].every((x) => x.resolved === s.resolved && x.survived === s.survived && x.brierE6 === s.brierE6),
      `${s.resolved} resolved, ${s.survived} still trading, Brier ${(s.brierE6 / 1e6).toFixed(4)}`,
    );
    const early = known.filter((o) => o.status !== "unresolved" && !(o.checked_at >= forecasts.get(o.pool).created_at + h * 3600));
    check(`${h}-hour checks were made at least ${h} hours after each launch`, early.length === 0, early.length ? `${early.length} too early` : "");
  }
  return { checks, account: b, levels, address, commit: tx };
}

// Checks the whole record: the pinned ledger account, every batch number below its batch_count published and passing
// verifyBatch (with `launches` and `archiveRpc` passed through), nothing listed beyond it, one forecast per pool across the ledger, and
// the published scoreboard recomputed from the batches that pass.
export async function verifyRecord({ loadBatch, loadModel, listed = [], summary = null, rpc: rpcUrl = DEVNET_RPC, mainnetRpc = MAINNET_RPC, archiveRpc = null, launches = "all", anchors = PINNED, onBatch = () => {} }) {
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  check("the ledger address is derived from the pinned authority", (await ledgerAddress(anchors)) === anchors.ledger, anchors.ledger);
  const la = await getAccount(rpcUrl, anchors.ledger);
  const led = la && la.owner === anchors.program ? decodeLedger(la.data) : null;
  check("the ledger account belongs to The Actuary program and the pinned authority", led && led.authority === anchors.authority, led ? `${led.batchCount} batches` : "missing");
  if (!led) return { checks, batches: [] };
  const program = await programState(rpcUrl, anchors.program);
  const batches = [];
  const owner = new Map();
  const repeats = [];
  for (let id = 0; id < led.batchCount; id++) {
    const file = await loadBatch(id).catch(() => null);
    let result = { checks: [{ name: "the batch file is published", ok: false, detail: `batch ${id}` }] };
    if (file) {
      const model = await loadModel(file.model_hash).catch(() => null);
      result = model
        ? await verifyBatch(file, model, { rpc: rpcUrl, mainnetRpc, archiveRpc, launches, anchors, program }).catch((e) => ({ checks: [{ name: "the batch could be checked", ok: false, detail: e.message }] }))
        : { checks: [{ name: "the model file is published", ok: false, detail: file.model_hash }] };
      for (const s of file.leaves) {
        const pool = JSON.parse(s).pool;
        if (owner.has(pool)) repeats.push(owner.get(pool) === id ? `${pool} twice in batch ${id}` : `${pool} in batches ${owner.get(pool)} and ${id}`);
        else owner.set(pool, id);
      }
    }
    const entry = { id, file, account: result.account ?? null, checks: result.checks, pass: result.checks.every((c) => c.ok !== false) };
    batches.push(entry);
    onBatch(entry, led.batchCount);
  }
  const missing = batches.filter((b) => !b.file).map((b) => b.id);
  check(`every batch on chain is published (0 to ${led.batchCount - 1})`, missing.length === 0, missing.length ? `missing: ${missing.join(", ")}` : "");
  const extra = listed.filter((id) => !(Number.isSafeInteger(id) && id >= 0 && id < led.batchCount));
  check("nothing is published beyond the ledger's batch count", extra.length === 0, extra.join(", "));
  const stale = batches.filter((b) => b.account && b.account.committedSlot <= program.deploySlot).map((b) => b.id);
  check(
    "no batch was committed before the program's last deploy",
    stale.length === 0,
    stale.length ? `${stale.join(", ")}: nothing on chain shows they are unchanged, so they are left out of the score` : `last deployed in slot ${program.deploySlot}`,
  );
  const failing = batches.filter((b) => b.file && !b.pass && !stale.includes(b.id)).map((b) => b.id);
  check("every batch committed since then passes its checks", failing.length === 0, failing.length ? `failing: ${failing.join(", ")}` : "");
  check("each pool has one forecast in the whole ledger", repeats.length === 0, repeats.slice(0, 3).join("; "));
  if (summary) {
    const passing = batches.filter((b) => b.pass);
    const diffs = HORIZONS.filter((h) => {
      const s = scoreboard(passing.flatMap((b) => scoreEntries(b.file, h)));
      const p = summary.brier?.[h];
      const bins = summary.calibration?.[h] ?? [];
      return !(p && p.n === s.n && (p.alive ?? 0) === s.alive && (s.n ? p.model === s.brier : true) && s.bins.every((bin, k) => (bins[k]?.n ?? 0) === bin.n && (bins[k]?.alive ?? 0) === bin.alive));
    });
    check("the scoreboard follows from the batches that pass", diffs.length === 0, diffs.length ? `differs at ${diffs.join(" and ")} hours` : `counted from ${passing.length} batches`);
  }
  return { checks, batches, ledger: led, program };
}
