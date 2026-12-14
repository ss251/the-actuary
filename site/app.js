import {
  DEVNET_RPC,
  BROWSER_MAINNET_RPC,
  ARCHIVE_RPC,
  ARCHIVE_PER_MINUTE,
  verifyBatch,
  verifyRecord,
  proofFor,
  forecastFromInputs,
  hex,
} from "./actuary-verify.js";

/* The Actuary, round 4: "The Hourly Bill".
   Signature: the roll. Every pool in a batch, by name, in order of its committed odds.
   A pool is struck through in red when it stops trading and set in reverse when it survives. */

const view = document.getElementById("view");
const cache = new Map();
const get = (path) => {
  if (!cache.has(path)) {
    cache.set(
      path,
      fetch(`data/${path}`, { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(r.status === 404 ? "Not found." : `Could not load ${path} (${r.status}).`);
        return r.json();
      }),
    );
  }
  return cache.get(path);
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pctBp = (bp) => `${(bp / 100).toFixed(bp < 100 ? 2 : 1)}%`;
const oddsBp = (bp) => (bp / 100).toFixed(bp < 100 ? 2 : 1);
const pctF = (f) => `${(f * 100).toFixed(f < 0.01 ? 2 : 1)}%`;
const pc = (f) => `${+(f * 100).toFixed(2)}%`;
const num = (n) => Number(n).toLocaleString("en-US");
const utc = (t) =>
  new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
const hm = (t) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
const span = (s) => (s >= 5400 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`);
const nowS = () => Math.floor(Date.now() / 1000);
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-6)}` : (a ?? ""));
const explorer = (kind, id, cluster) => `https://explorer.solana.com/${kind}/${id}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
const ext = (href, text, cls = "") => `<a href="${href}" target="_blank" rel="noopener"${cls ? ` class="${cls}"` : ""}>${text}</a>`;
const slur = /n[i1]gg|f[a@]gg|k[i1]ke\b|ch[i1]nk|\bsp[i1]c\b|retard|tr[a@]nn(y|ie)|\bcoons?\b|wetback|\bg[o0]{2}k/i;
const shown = (name) => (name && !slur.test(name) ? name : "");
const label = (r) => esc(shown(r.symbol) || shown(r.name) || short(r.pool));
const yn = (v) => (v ? "Yes" : "No");
const readerRpc = () => localStorage.getItem("actuary.rpc") || DEVNET_RPC;
const readerMainnetRpc = () => localStorage.getItem("actuary.mainnetRpc") || BROWSER_MAINNET_RPC;
const hashBtn = (full) =>
  `<button type="button" class="hash" data-copy="${esc(full)}" data-label="${esc(short(full))}" aria-label="Copy ${esc(full)}">${esc(short(full))}</button>`;
const hashLike = /\b(?:[1-9A-HJ-NP-Za-km-z]{32,88}|[0-9a-f]{40,})\b/g;
const detailHtml = (d) => esc(d).replace(/\bslot (\d{5,})/g, (_, n) => `slot ${num(n)}`).replace(hashLike, (m) => `<span class="mono-frag" title="${m}">${short(m)}</span>`);

/* ---------- statistics (same arithmetic as round 3; nothing invented) ---------- */

const stateOf = (r, h) => {
  const o = r.outcome?.[h];
  return !o ? "" : o.status === "alive" ? "alive" : o.status === "dead" ? "dead" : "unres";
};
const expected = (rows, h) => rows.reduce((a, r) => a + r[`p${h}`], 0) / 1e4;
const sdev = (rows, h) => Math.sqrt(rows.reduce((a, r) => { const p = r[`p${h}`] / 1e4; return a + p * (1 - p); }, 0));
function cohort(rows) {
  const n = rows.length, e24 = expected(rows, 24), sd24 = sdev(rows, 24), e72 = expected(rows, 72), sd72 = sdev(rows, 72);
  return {
    n, e24, e72,
    lo24: Math.max(0, Math.round(e24 - 1.645 * sd24)), hi24: Math.min(n, Math.round(e24 + 1.645 * sd24)),
    lo72: Math.max(0, Math.round(e72 - 1.645 * sd72)), hi72: Math.min(n, Math.round(e72 + 1.645 * sd72)),
  };
}
function batchStats(rows) {
  const base = cohort(rows);
  const out = (h) => {
    const res = [];
    let alive = 0, dead = 0, unres = 0, pending = 0;
    for (const r of rows) {
      const s = stateOf(r, h);
      if (s === "alive") { alive++; res.push(r); } else if (s === "dead") { dead++; res.push(r); } else if (s === "unres") unres++; else pending++;
    }
    const sub = cohort(res);
    return { alive, dead, unres, pending, resolved: alive + dead, has: alive + dead > 0, exp: h === 24 ? sub.e24 : sub.e72, lo: h === 24 ? sub.lo24 : sub.lo72, hi: h === 24 ? sub.hi24 : sub.hi72 };
  };
  const chk = (key) => {
    let ok = 0, trading = 0;
    for (const r of rows) {
      const c = r.checks?.[key], d = r.checks?.[`${key}_dest`];
      if (c && c.status === "ok") { ok++; if ((c.trades || 0) > 0 || (d && d.status === "ok" && (d.trades || 0) > 0)) trading++; }
    }
    return { ok, trading, has: ok >= Math.max(1, Math.floor(base.n * 0.5)) };
  };
  const born = rows.length ? Math.min(...rows.map((r) => r.created_at)) : 0;
  return {
    ...base,
    active1h: cohort(rows.filter((r) => r.cohort === "active1h")),
    birth: cohort(rows.filter((r) => r.cohort === "birth")),
    h1: chk("h1"), h6: chk("h6"),
    o24: out(24), o72: out(72),
    firstDue24: born ? born + 86400 : 0,
    firstDue72: born ? born + 3 * 86400 : 0,
  };
}

/* ---------- the roll (signature) ---------- */

const tier = (p) => (p >= 1000 ? "t1" : p >= 300 ? "t2" : "t3");
// Latest interim trading check (1 h or 6 h). Provisional: a quiet hour is not the scored 24 h outcome.
function lastCheck(r) {
  for (const k of ["h6", "h1"]) {
    const c = r.checks?.[k];
    if (c && c.status === "ok") {
      const d = r.checks?.[`${k}_dest`];
      return { at: k.slice(1), trading: (c.trades || 0) > 0 || (d && d.status === "ok" && (d.trades || 0) > 0) };
    }
  }
  return null;
}
function rollState(r) {
  const o = stateOf(r, 24);
  if (o) return o;
  const c = lastCheck(r);
  return c && !c.trading ? "quiet" : "";
}
function rollCounts(rows) {
  const n = { alive: 0, dead: 0, unres: 0, quiet: 0, unchecked: 0 };
  const tradedAt = {};
  let at = "";
  for (const r of rows) {
    const s = rollState(r);
    if (s) n[s]++;
    else if (lastCheck(r)) { const h = lastCheck(r).at; tradedAt[h] = (tradedAt[h] || 0) + 1; }
    else n.unchecked++;
    if (s === "quiet") at = lastCheck(r).at;
  }
  return { ...n, tradedAt, at };
}
function rollHtml(rows, batchId, { compact = false, title = "The roll" } = {}) {
  const sorted = [...rows].sort((a, c) => c.p24 - a.p24 || a.i - c.i);
  const seen = {};
  for (const r of rows) { const k = label(r); seen[k] = (seen[k] || 0) + 1; }
  const groups = [];
  for (const r of sorted) {
    if (!groups.length || oddsBp(groups[groups.length - 1].p) !== oddsBp(r.p24)) groups.push({ p: r.p24, rs: [] });
    groups[groups.length - 1].rs.push(r);
  }
  const word = { alive: ", still trading at 24 hours", dead: ", stopped trading by the 24-hour check", unres: ", unresolved", quiet: ", no trades in the hour before its latest check" };
  const name = (r) => {
    const s = rollState(r);
    const stub = seen[label(r)] > 1 ? `<span class="stub">·${esc(r.mint.slice(0, 3))}</span>` : "";
    return `<a class="n ${tier(r.p24)}${s ? ` ${s}` : ""}" data-i="${r.i}" href="#/forecast/${batchId}/${r.i}" aria-label="${label(r)}${stub ? ` (mint ${esc(r.mint.slice(0, 4))})` : ""}, ${pctBp(r.p24)}${word[s] || ""}">${label(r)}${stub}</a>`;
  };
  const body = groups
    .map((g) => {
      // Per-group verdict once outcomes settle: counted survivors against the sum of the sealed odds.
      const res = g.rs.filter((r) => ["alive", "dead"].includes(stateOf(r, 24)));
      const lived = res.filter((r) => stateOf(r, 24) === "alive").length;
      const exp = res.reduce((a, r) => a + r.p24, 0) / 1e4;
      const verdict = res.length ? `<span class="rate-v"><strong>${lived}</strong> of ${res.length} lived<br /><em>${exp.toFixed(1)} forecast</em></span>` : `<span class="rate-v">${g.rs.length} ${g.rs.length === 1 ? "pool" : "pools"}<br /><em>${(g.rs.reduce((a, r) => a + r.p24, 0) / 1e4).toFixed(1)} forecast</em></span>`;
      return `<div class="rg"><p class="rate">${oddsBp(g.p)}<small>%</small>${verdict}</p><p class="names">${g.rs.map(name).join(" ")}</p></div>`;
    })
    .join("");
  const c = rollCounts(rows);
  const key = [
    c.alive && `<span><i class="ks ks-alive" aria-hidden="true">Abc</i>${c.alive} still trading at 24 h</span>`,
    c.dead && `<span><i class="ks ks-dead" aria-hidden="true">Abc</i>${c.dead} stopped by 24 h</span>`,
    c.quiet && `<span><i class="ks ks-quiet" aria-hidden="true">Abc</i>${c.quiet} quiet at the ${c.at} h check (provisional)</span>`,
    c.unres && `<span><i class="ks ks-unres" aria-hidden="true">Abc</i>${c.unres} unresolved</span>`,
    ...Object.entries(c.tradedAt).sort((a, b) => b[0] - a[0]).map(([h, k]) => `<span>${k} ${c.alive || c.dead ? "pending, last seen trading" : "traded"} at the ${h} h check</span>`),
    c.unchecked && `<span>${c.unchecked} ${c.alive || c.dead ? "pending, " : ""}not yet checked</span>`,
  ].filter(Boolean).join("");
  return `<section class="roll-wrap${compact ? " is-compact" : ""}${c.alive || c.dead ? " is-settled" : ""}" aria-labelledby="roll-h-${batchId}">
    <h2 class="roll-h" id="roll-h-${batchId}">${title} <span>${num(rows.length)} pools in bill No.&nbsp;${batchId}, grouped by sealed odds of trading 24 h after launch</span></h2>
    <a class="skip-roll" href="#after-roll-${batchId}">Skip the roll</a>
    <p class="roll-key">${key}</p>
    <div class="roll">${body}</div>
    <span id="after-roll-${batchId}" tabindex="-1"></span>
  </section>`;
}

/* ---------- the staircase: survivors at each check, solid when counted, open when forecast ---------- */

function staircaseHtml(rows) {
  const st = batchStats(rows);
  const steps = [{ at: "Launch", n: st.n, kind: "obs", note: "pools in the bill" }];
  if (st.h1.has && st.h1.trading < st.h1.ok) steps.push({ at: "1 h", n: st.h1.trading, kind: "obs", note: `traded, of ${num(st.h1.ok)} checked` });
  if (st.h6.has) steps.push({ at: "6 h", n: st.h6.trading, kind: "obs", note: `traded, of ${num(st.h6.ok)} checked` });
  if (st.o24.has) {
    steps.push({ at: "24 h", n: st.o24.alive, kind: "obs", note: `of ${num(st.o24.resolved)} settled`, exp: st.o24.exp, lo: st.o24.lo, hi: st.o24.hi });
  } else {
    steps.push({ at: "24 h", n: st.e24, kind: "exp", note: `forecast, 90% range ${st.lo24}–${st.hi24}` });
  }
  if (st.o72.has) steps.push({ at: "72 h", n: st.o72.alive, kind: "obs", note: `of ${num(st.o72.resolved)} settled` });
  else steps.push({ at: "72 h", n: st.e72, kind: "exp", note: `forecast, 90% range ${st.lo72}–${st.hi72}` });
  const max = st.n || 1;
  const cols = steps
    .map((s) => {
      const h = Math.max(0.6, (s.n / max) * 100);
      const shownN = s.kind === "exp" ? s.n.toFixed(1) : s.n;
      return `<li class="step is-${s.kind}">
        <span class="step-col"><span class="step-n">${s.kind === "exp" ? `<em>${shownN}</em>` : num(shownN)}</span>
        <span class="step-bar" style="--h:${(h / 100).toFixed(4)}"></span></span>
        <span class="step-at">${s.at}</span>
        <span class="step-note">${esc(s.note)}${s.exp !== undefined ? `; forecast ${s.exp.toFixed(1)}, range ${s.lo}–${s.hi}` : ""}</span>
      </li>`;
    })
    .join("");
  const aria = steps.map((s) => `${s.at}: ${s.kind === "exp" ? "forecast " + s.n.toFixed(1) : s.n}`).join("; ");
  return `<figure class="stairs" aria-label="Survivors at each check. ${esc(aria)}">
    <ol class="steps" style="--cols:${steps.length}">${cols}</ol>
    <figcaption><span class="cap-obs">Counted</span><span class="cap-exp">Sealed forecast</span></figcaption>
  </figure>`;
}

/* ---------- verification register (.vbox contract kept for the harness) ---------- */

const CHECK_COPY = {
  "the file names The Actuary's program and ledger": "Published file names the pinned program and ledger",
  "every leaf is canonical JSON": "Every forecast leaf is canonical JSON",
  "leaves hash to the published root": "Leaves hash to the published Merkle root",
  "each pool appears once in this batch": "No pool appears twice in this bill",
  "a Batch account of The Actuary program exists at the address derived from the ledger and batch number": "The bill's account exists on Solana at its derived address",
  "the account belongs to this ledger and batch number": "That account belongs to this ledger and bill number",
  "on-chain root matches the leaves": "Root stored on Solana matches the leaves",
  "on-chain count matches the leaves": "Forecast count on Solana matches the leaves",
  "the program has not been redeployed since this batch was committed": "Program not redeployed since this bill was sealed",
  "the commit transaction carries the same root, count and window": "Seal transaction carries the same root, count and window",
  "model file hashes to the on-chain model hash": "Model file matches the committed model hash",
  "every leaf names that model": "Every leaf names that model",
  "every forecast follows from its inputs under the model": "Every probability follows from its inputs under the model",
  "every forecast was made inside the committed window, which closed before the commit": "Every forecast was made inside the window, closed before the seal",
  "committed before any 24-hour outcome window opened": "Sealed before any 24-hour outcome window opened",
};
function humanCheckName(raw) {
  if (CHECK_COPY[raw]) return CHECK_COPY[raw];
  if (raw.startsWith("the program can still be upgraded, by ")) return `Program can still be upgraded by ${raw.slice("the program can still be upgraded, by ".length)}`;
  if (raw === "the program can no longer be upgraded") return "Program can no longer be upgraded";
  return raw ? raw[0].toUpperCase() + raw.slice(1) : "";
}
function forgedLeaves(batchFile, model) {
  const out = [];
  if (!batchFile?.leaves || !model) return out;
  batchFile.leaves.forEach((raw, idx) => {
    try {
      const leaf = JSON.parse(raw);
      const exp = forecastFromInputs(model, leaf.inputs);
      if (exp.p24_bp !== leaf.p24_bp || exp.p72_bp !== leaf.p72_bp) out.push({ idx, leaf, exp });
    } catch {}
  });
  return out;
}
function enrichChecks(checks, batchFile, model, forged = []) {
  const computedRoot = checks.find((c) => c.name === "leaves hash to the published root")?.detail || "";
  return checks.map((c) => {
    let detail = c.detail || "";
    if (c.ok === false && c.name === "leaves hash to the published root" && batchFile?.root) detail = `Computed ${computedRoot} ≠ published ${batchFile.root}`;
    else if (c.ok === false && c.name === "on-chain root matches the leaves" && computedRoot && c.detail) detail = `On chain ${c.detail} ≠ computed ${computedRoot}`;
    else if (c.ok === false && c.name === "every forecast follows from its inputs under the model" && forged.length) {
      detail = forged
        .slice(0, 3)
        .map((f) => `${shown(f.leaf.symbol) || short(f.leaf.pool)}: published ${pctBp(f.leaf.p24_bp)}, model says ${pctBp(f.exp.p24_bp)}`)
        .join("; ") + (forged.length > 3 ? ` (+${forged.length - 3} more)` : "");
    } else if (c.name === "the account belongs to this ledger and batch number" && detail.includes(" #")) {
      const [addr, idPart] = detail.split(" #");
      detail = `Ledger ${addr}, bill No. ${idPart}`;
    }
    return { ...c, displayName: humanCheckName(c.name), displayDetail: detail };
  });
}
const kindOf = (c) => (c.ok === false ? "fail" : c.unchecked ? "unread" : c.ok === null ? "note" : "pass");
const kindWord = { pass: "Pass", fail: "Failed", note: "Note", unread: "Unread" };
const checkList = (checks) =>
  `<ol class="checks">${checks
    .map((c, n) => {
      const k = kindOf(c);
      return `<li class="is-${k}"><span class="c-no">${String(n + 1).padStart(2, "\u2007")}</span><span class="c-word">${kindWord[k]}</span><span class="c-body"><span class="c-name">${detailHtml(c.displayName)}</span>${c.displayDetail ? `<span class="c-detail">${detailHtml(c.displayDetail)}</span>` : ""}</span></li>`;
    })
    .join("")}</ol>`;
const tallyOf = (checks) => {
  const n = { pass: 0, fail: 0, note: 0, unread: 0 };
  for (const c of checks) n[kindOf(c)]++;
  const failed = checks.flatMap((c, i) => (kindOf(c) === "fail" ? [String(i + 1)] : []));
  const list = failed.length > 1 ? `${failed.slice(0, -1).join(", ")} and ${failed[failed.length - 1]}` : failed[0];
  return [n.fail && `Checks ${list} failed`, n.unread && `${n.unread} unread`, `${n.pass} passed`, n.note && `${n.note} ${n.note === 1 ? "note" : "notes"}`]
    .filter(Boolean)
    .map((t) => `<span class="nw">${t}</span>`)
    .join(", ");
};
const vbox = (id, action, idle, idleVerdict) =>
  `<section class="vbox" data-state="idle" data-idle="${esc(idle)}" aria-label="Verify in your browser">
    <div class="v-head">
      <div class="v-text">
        <p class="verdict" role="status">${esc(idleVerdict)}</p>
        <p class="tally">${esc(idle)}</p>
      </div>
      <div class="v-actions"><button type="button" class="btn btn-ink" id="${id}">${esc(action)}</button></div>
    </div>
    <div class="v-meter" aria-hidden="true"><span></span></div>
    <div id="result"></div>
  </section>`;
function setVerdict(kind, text, tally = "", progress = null) {
  const box = view.querySelector(".vbox");
  if (!box) return;
  box.dataset.state = kind;
  box.querySelector(".verdict").textContent = text;
  box.querySelector(".tally").innerHTML = tally || esc(kind === "running" ? box.dataset.idle : "");
  box.setAttribute("aria-busy", String(kind === "running"));
  const bar = box.querySelector(".v-meter span");
  if (bar) bar.style.setProperty("--p", progress === null ? (kind === "running" ? 0.06 : 0) : progress.toFixed(3));
  view.querySelector(".bill-left")?.classList.toggle("is-unproven", kind === "fail");
  if ((kind === "pass" || kind === "fail" || kind === "note") && matchMedia("(max-width: 900px)").matches) box.scrollIntoView({ block: "start" });
  const lede = view.querySelector("[data-fail]");
  if (lede) {
    lede.dataset.was ??= lede.innerHTML;
    lede.innerHTML = kind === "fail" ? esc(lede.dataset.fail) : lede.dataset.was;
  }
}
const rpcLabel = (url, fb) => { try { const h = new URL(url).hostname; return h === "api.devnet.solana.com" ? "Solana devnet RPC" : h.includes("publicnode") ? "PublicNode mainnet RPC" : h; } catch { return fb; } };
const rpcNote = (what, launches) =>
  `<p class="v-note">${what} via ${ext(readerRpc(), esc(rpcLabel(readerRpc(), "devnet RPC")))} (<a href="#" id="rpc">change</a>), and ${launches} via ${ext(readerMainnetRpc(), esc(rpcLabel(readerMainnetRpc(), "mainnet RPC")))} (<a href="#" id="mainnet-rpc">change</a>), falling back to Tatum archive (${ARCHIVE_PER_MINUTE}/min).</p>`;
function bindRpc(rerun) {
  for (const [id, key, cluster, fallback] of [["rpc", "actuary.rpc", "devnet", DEVNET_RPC], ["mainnet-rpc", "actuary.mainnetRpc", "mainnet", BROWSER_MAINNET_RPC]]) {
    view.querySelector(`#${id}`)?.addEventListener("click", (e) => {
      e.preventDefault();
      const url = prompt(`Solana ${cluster} RPC endpoint to check against:`, localStorage.getItem(key) || fallback);
      if (url === null) return;
      if (url.trim()) localStorage.setItem(key, url.trim());
      else localStorage.removeItem(key);
      rerun();
    });
  }
}

/* ---------- calibration record ---------- */

const LOG_FLOOR = 0.001;
const lx = (v) => Math.max(0, Math.min(1, Math.log10(Math.max(v, LOG_FLOOR) / LOG_FLOOR) / 3)) * 100;
const strip = (f, obs, live, lo, hi) =>
  `<span class="cal-strip" aria-hidden="true">${[0.001, 0.01, 0.1, 1].map((v) => `<i class="g" style="left:${lx(v)}%"></i>`).join("")}${live && hi > lo ? `<i class="rng" style="left:${lx(lo).toFixed(2)}%;width:${(lx(hi) - lx(lo)).toFixed(2)}%"></i>` : ""}<i class="fc" style="left:${lx(f).toFixed(2)}%"></i><i class="z"></i><i class="ob${live ? "" : " is-back"}${obs > 0 ? "" : " is-zero"}" style="left:${obs > 0 ? lx(obs).toFixed(2) : 0}%"></i></span>`;
const band = (lo, hi) => `${+(lo * 100).toFixed(2)}–${pc(hi)}`;
function calibrationHtml(s, h) {
  const live = s.calibration[h].filter((b) => b.n);
  const back = (s.backfill?.[`h${h}`]?.calibration ?? []).filter((b) => b.n && b.meanForecast !== null);
  const row = (band, n, exp, act, bar, href) =>
    `<tr><th scope="row">${href ? `<a href="${href}">${band}</a>` : band}</th><td class="num hide-sm">${num(n)}</td><td class="num"><em>${exp.toFixed(1)}</em></td><td class="num strong">${act}</td><td class="cal-cell">${bar}</td></tr>`;
  const liveRows = live.map((b) => row(band(b.lo_bp / 1e4, Math.min(b.hi_bp, 10000) / 1e4), b.n, b.n * b.mean, b.alive, strip(b.mean, b.observed, true, b.lo, b.hi), `#/bin/${h}/${b.k}`)).join("");
  const backRows = back
    .map((b) => { const [lo, hi] = b.bin.split("-").map(Number); return row(band(lo, hi), b.n, b.n * b.meanForecast, Math.round(b.n * b.observed), strip(b.meanForecast, b.observed, false)); })
    .join("");
  return `<div class="table-wrap"><table class="cal">
    <thead><tr><th scope="col">Forecast band</th><th scope="col" class="num hide-sm">Pools</th><th scope="col" class="num">Expected</th><th scope="col" class="num">Trading</th><th scope="col" class="cal-axis"><span class="cal-scale" aria-hidden="true"><i class="z0">0</i>${[0.001, 0.01, 0.1, 1].map((v) => `<i style="left:${lx(v)}%">${pc(v)}</i>`).join("")}</span><span class="sr">Forecast against observed share</span></th></tr></thead>
    <tbody>${liveRows ? `<tr class="grp"><th colspan="5" scope="rowgroup">Live, sealed forecasts</th></tr>${liveRows}` : ""}${backRows ? `<tr class="grp"><th colspan="5" scope="rowgroup">Pre-launch backfill: a historical fit, not the live record</th></tr>${backRows}` : ""}</tbody>
  </table></div>
  <p class="cal-key"><span><i class="k-fc"></i>Mean forecast (open)</span><span><i class="k-ob"></i>Observed share (solid)${liveRows ? "; grey band: 90% Wilson range" : ""}${backRows ? "; grey dot: backfill" : ""}</span></p>`;
}
function recordLead(s, h) {
  const br = s.brier[h];
  const bf = s.backfill?.[`h${h}`];
  const sum = (bins, key) => bins.reduce((a, b) => a + (b.n ? b.n * b[key] : 0), 0);
  if (br.n) {
    return `<p class="record-lead">Across <strong>${num(br.n)}</strong> settled forecasts at ${h} hours the model expected <em>${sum(s.calibration[h], "mean").toFixed(1)}</em> pools to still be trading. <strong>${num(br.alive)}</strong> ${br.alive === 1 ? "was" : "were"}.</p>
      <p class="record-note">Brier score ${br.model.toFixed(4)}, against ${br.base_rate.toFixed(4)} for a constant ${pctBp(br.base_rate_bp)} forecast (the base rate the model was trained on). Lower is better. Open a band to see its pools.</p>`;
  }
  return `<p class="record-lead">No live ${h}&#8209;hour outcome has settled yet.${s.first_outcome_at ? ` The first lands around ${utc(s.first_outcome_at + (h - 24) * 3600)}.` : ""}</p>
    <p class="record-note">Until then the table shows the pre-launch backfill only${bf ? `: across ${num(bf.n)} older pools the model expected ${Math.round(sum(bf.calibration, "meanForecast"))} to be trading at ${h} hours, and ${bf.alive} were` : ""}.</p>`;
}

/* ---------- flags ---------- */

const flagOf = (l, b) => {
  if (l.program_deployed_slot && b.committed_slot <= l.program_deployed_slot) return "before the current program";
  if (!b.launch_proofs) return "launch times unproven";
  if (b.committed_in_time === false) return "sealed late";
  return "";
};
const flagNotes = (l) => ({
  "before the current program": `Sealed before the program was last deployed at slot ${num(l.program_deployed_slot ?? 0)}. Fails verification and is left out of the score.`,
  "launch times unproven": "Sealed before forecasts carried mainnet pool-creation signatures, so launch times cannot be proven. Left out of the score.",
  "sealed late": "Holds a pool launched more than 23 hours before the seal, so its 24-hour outcome could already be seen. Left out of the score.",
});

/* ---------- views ---------- */

function billhead(parts) {
  // parts: strings, or [text, keepOnPhone=false]; the first part is always kept.
  return `<p class="billhead">${parts
    .filter(Boolean)
    .map((p, k) => {
      const [t, keep] = Array.isArray(p) ? p : [p, k === 0];
      return `<span class="${k === 0 ? "lead" : ""}${keep ? "" : " hide-sm"}">${t}</span>`;
    })
    .join("")}</p>`;
}

function lateText(s) {
  const late = nowS() - s.next_commit_at;
  if (late <= 900) return null;
  const next = (s.last_batch?.batch_id ?? -1) + 1;
  return `Bill No.&nbsp;${next} is ${late >= 5400 ? `${Math.floor(late / 3600)} h` : `${Math.round(late / 60)} min`} late`;
}

const KEY = `<p class="enc-key"><span class="sw sw-open" aria-hidden="true"></span>Sealed forecast <span class="sw sw-solid" aria-hidden="true"></span>Counted</p>`;

function heroCount(rows, batchId, { interim = false, cta = "", key = false } = {}) {
  const st = batchStats(rows);
  let big, solid, kline, facts;
  if (st.o24.has) {
    const where = st.o24.alive > st.o24.hi ? "above" : st.o24.alive < st.o24.lo ? "below" : "inside";
    big = st.o24.alive; solid = true;
    kline = `of ${num(st.o24.resolved)} settled pools in bill&nbsp;No.&nbsp;${batchId} still trading at 24&nbsp;h, so far`;
    facts = [[`Forecast for these ${num(st.o24.resolved)}`, `<em>${st.o24.exp.toFixed(1)}</em>`], ["Their 90% range", `<em>${st.o24.lo}–${st.o24.hi}</em>`], [`Sealed for all ${num(st.n)}`, `<em>${st.e24.toFixed(1)}</em>`], ["Not settled", num(st.o24.pending + st.o24.unres)]];
  } else if (interim && st.h6.has) {
    big = st.h6.trading; solid = true;
    kline = `of ${num(st.h6.ok)} pools in bill&nbsp;No.&nbsp;${batchId} still trading at the 6&nbsp;h check`;
    facts = [["Forecast at 24 h", `<em>${st.e24.toFixed(1)}</em>`], ["90% range", `<em>${st.lo24}–${st.hi24}</em>`], ["Forecast at 72 h", `<em>${st.e72.toFixed(1)}</em>`]];
  } else {
    big = Math.round(st.e24); solid = false;
    kline = `of ${num(st.n)} new pools in bill&nbsp;No.&nbsp;${batchId} expected to still trade 24&nbsp;h after launch`;
    facts = [["Forecast", `<em>${st.e24.toFixed(1)}</em>`], ["90% range", `<em>${st.lo24}–${st.hi24}</em>`], ["At 72 h", `<em>${st.e72.toFixed(1)}</em>`], ["First 24 h check", `${utc(st.firstDue24).replace(" UTC", "")}<small>UTC</small>`]];
  }
  return `<div class="count">
    <h1 class="count-top"><span class="big${solid ? "" : " is-exp"}">${big}</span> <span class="kline">${kline}</span></h1>
    ${key ? KEY : ""}
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
    ${cta}
  </div>`;
}

async function scoreboardView() {
  const [s, l] = await Promise.all([get("summary.json"), get("ledger.json").catch(() => null)]);
  const lb = s.last_batch;
  const [rows, b] = lb ? await Promise.all([get(`forecasts/${lb.batch_id}.json`).catch(() => []), get(`batches/${lb.batch_id}.json`).catch(() => null)]) : [[], null];
  const entry = l?.batches?.find((x) => x.batch_id === lb?.batch_id);
  const slot = entry && entry.committed_at === lb?.committed_at ? entry.committed_slot : b?.committed_slot;
  const late = lb ? lateText(s) : null;
  const poolsTotal = Object.values(s.pools ?? {}).reduce((a, c) => a + c, 0);

  // The earlier bill: the newest one settled at 24 h, else the newest one with a 6 h trading check.
  let then = null, thenRows = [], thenMode = "";
  if (l) {
    const older = [...l.batches].reverse().filter((x) => x.batch_id !== lb?.batch_id && !flagOf(l, x));
    then = older.find((x) => x.resolved.includes(24)) || null;
    if (then) { thenRows = await get(`forecasts/${then.batch_id}.json`).catch(() => []); thenMode = "day"; }
    else {
      for (const x of older.slice(0, 12)) {
        const rs = await get(`forecasts/${x.batch_id}.json`).catch(() => []);
        if (rs.length && batchStats(rs).h6.has) { then = x; thenRows = rs; thenMode = "six"; break; }
      }
    }
  }

  const hero = rows.length
    ? `<div class="hero">
        ${heroCount(rows, lb.batch_id, { key: true, cta: `<div class="hero-act"><a class="btn btn-ink" href="#/batch/${lb.batch_id}">Verify bill No.&nbsp;${lb.batch_id}</a></div>` })}
        ${rollHtml(rows, lb.batch_id)}
      </div>`
    : `<div class="hero"><h1 class="kline">Will a new Solana pool still be trading 24 h after launch?</h1></div>`;

  let thenHtml = "";
  if (then && thenRows.length) {
    const ts = batchStats(thenRows);
    const head = thenMode === "day" ? `Bill No.&nbsp;${then.batch_id}, a day on` : `Bill No.&nbsp;${then.batch_id}, six hours on`;
    const lead = thenMode === "day"
      ? `Sealed ${utc(then.committed_at)}. ${num(ts.o24.alive)} of ${num(ts.o24.resolved)} settled pools still trade; the bill forecast ${ts.o24.exp.toFixed(1)}.`
      : `Sealed ${utc(then.committed_at)}. At the 6 h check, ${num(ts.h6.ok - ts.h6.trading)} of ${num(ts.h6.ok)} pools had not traded in the hour before. A quiet hour is provisional; the scored outcome comes at 24 h.`;
    thenHtml = `<section class="sec">
      <div class="sec-h"><h2>${head}</h2><a class="sec-link" href="#/batch/${then.batch_id}">Open bill No.&nbsp;${then.batch_id}</a></div>
      <p class="sec-lead">${lead}</p>
      <div class="then-grid">${rollHtml(thenRows, then.batch_id, { compact: true, title: "Roll" })}<div class="then-stairs"><h3 class="col-h">Survivors at each check</h3>${staircaseHtml(thenRows)}</div></div>
    </section>`;
  }

  view.innerHTML = `
    ${lb ? billhead([`Hourly bill No.&nbsp;${lb.batch_id}`, `${num(lb.count)} new Solana pools`, [`Sealed ${utc(lb.committed_at)}`, true], slot ? `Slot ${num(slot)}` : "", late ? [`<strong class="late">${late}</strong>`, true] : `Next bill due ${hm(s.next_commit_at)} UTC`]) : ""}
    ${hero}
    ${thenHtml}
    <section class="sec">
      <div class="sec-h">
        <h2>Track record</h2>
        <div class="switch" role="group" aria-label="Forecast horizon">
          <button type="button" data-h="24" aria-pressed="true">24 hours</button>
          <button type="button" data-h="72" aria-pressed="false">72 hours</button>
        </div>
      </div>
      <div class="record-grid">
        <div><div id="record"></div><div id="cal"></div></div>
        <aside class="ledger-box" aria-label="Ledger">
          <dl class="tallies">
            <div><dt>Forecasts sealed</dt><dd>${num(s.forecasts)}</dd></div>
            <div><dt>Hourly bills</dt><dd><a href="#/batches">${num(s.batches)}</a></dd></div>
            <div><dt>Pools tracked</dt><dd>${num(poolsTotal)}</dd></div>
            <div><dt>Settled at 24 h</dt><dd>${num(s.brier[24].n ?? 0)}</dd></div>
          </dl>
          <p class="ledger-foot">Model <a href="#/method">${esc(s.model?.name)}</a>. ${lb ? ext(explorer("tx", lb.sig, s.cluster), "Latest seal on Solana Explorer") : ""}</p>
        </aside>
      </div>
    </section>`;

  const drawRecord = (h) => {
    view.querySelectorAll("[data-h]").forEach((x) => x.setAttribute("aria-pressed", String(Number(x.dataset.h) === h)));
    view.querySelector("#record").innerHTML = recordLead(s, h);
    view.querySelector("#cal").innerHTML = calibrationHtml(s, h);
  };
  view.querySelectorAll("[data-h]").forEach((x) => x.addEventListener("click", () => drawRecord(Number(x.dataset.h))));
  drawRecord(24);
}

function tallyStrip(rows) {
  if (!rows?.length) return "";
  const sorted = [...rows].sort((a, c) => c.p24 - a.p24 || a.i - c.i);
  return `<span class="tstrip" aria-hidden="true">${sorted.map((r) => `<i class="${tier(r.p24)} ${rollState(r)}"></i>`).join("")}</span>`;
}

async function runVerifyAll(l) {
  const btn = view.querySelector("#verify-all");
  const out = view.querySelector("#result");
  btn.disabled = true;
  btn.textContent = "Checking…";
  setVerdict("running", "Checking every bill against Solana…");
  try {
    const { checks, batches } = await verifyRecord({
      loadBatch: (id) => get(`batches/${id}.json`),
      loadModel: (hash) => get(`models/${hash}.json`),
      listed: l.batches.map((b) => b.batch_id),
      summary: await get("summary.json"),
      rpc: readerRpc(),
      mainnetRpc: readerMainnetRpc(),
      archiveRpc: ARCHIVE_RPC,
      launches: 2,
      onBatch: (b, n) => setVerdict("running", "Checking every bill against Solana…", `Checked ${b.id + 1} of ${n} bills`, (b.id + 1) / n),
    });
    const enriched = enrichChecks(checks, null, null);
    const unchecked = batches.filter((b) => b.checks.some((c) => c.unchecked)).length;
    const passed = batches.filter((b) => b.pass).length;
    const failed = enriched.some((c) => c.ok === false);
    setVerdict(failed || passed < batches.length ? "fail" : unchecked ? "note" : "pass", `${passed} of ${batches.length} bills pass${unchecked ? ` (${unchecked} without launch reads)` : ""}`, tallyOf(enriched), 1);
    out.innerHTML = checkList(enriched) + rpcNote("Read every bill account, the program account and every seal transaction", "the creation transactions of two random pools per bill");
    bindRpc(() => runVerifyAll(l));
    btn.textContent = "Verify again";
    btn.className = "btn btn-line";
    btn.disabled = false;
  } catch (e) {
    setVerdict("error", "The check could not finish", "", 0);
    out.innerHTML = `<p class="v-note error-msg">${esc(e.message)}</p>`;
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

async function batchesView() {
  const l = await get("ledger.json");
  const flags = l.batches.map((b) => flagOf(l, b));
  const used = [...new Set(flags.filter(Boolean))];
  const notes = flagNotes(l);
  const counted = flags.filter((f) => !f).length;
  const newest = [...l.batches].reverse();
  const rowsBy = new Map();
  await Promise.all(newest.slice(0, 48).map(async (b) => { const rows = await get(`forecasts/${b.batch_id}.json`).catch(() => []); if (rows.length) rowsBy.set(b.batch_id, rows); }));

  const gap = (b, older) => {
    const miss = older ? Math.round((b.committed_at - older.committed_at) / 3600) - 1 : 0;
    if (miss < 1) return "";
    return `<tr class="gap"><td colspan="7">${miss === 1 ? `No bill around ${utc(b.committed_at - 3600)}` : `No bills for ${miss} hours, ${utc(older.committed_at + 3600)} to ${utc(b.committed_at - 3600)}`}</td></tr>`;
  };
  const tr = (b) => {
    const flag = flagOf(l, b);
    const rows = rowsBy.get(b.batch_id);
    const st = rows ? batchStats(rows) : null;
    let obs = `<span class="muted">Pending</span>`;
    let verdict = flag ? `<span class="flag">Left out: ${esc(flag)}</span>` : st ? `<span class="muted">Settles ${utc(st.firstDue24).replace(" UTC", "")}</span>` : "";
    if (st?.o24.has) {
      obs = `<strong>${num(st.o24.alive)}</strong><span class="muted"> / ${num(st.o24.resolved)}</span>`;
      if (!flag) verdict = st.o24.alive >= st.o24.lo && st.o24.alive <= st.o24.hi ? `Inside ${st.o24.lo}–${st.o24.hi}` : `<strong class="red">Outside ${st.o24.lo}–${st.o24.hi}</strong>`;
    }
    return `<tr${flag ? ' class="is-flagged"' : ""}>
      <td><a class="bno" href="#/batch/${b.batch_id}"><span class="sr">Bill </span>No.&nbsp;${b.batch_id}</a><span class="b-time">${utc(b.committed_at).replace(" UTC", "")}</span></td>
      <td class="mono hide-sm">${utc(b.committed_at).replace(" UTC", "")}</td>
      <td class="num hide-sm">${num(b.count)}</td>
      <td class="strip-cell">${tallyStrip(rows)}</td>
      <td class="num"><em>${st ? Math.round(st.e24) : "–"}</em></td>
      <td class="num">${obs}</td>
      <td class="hide-sm">${verdict}</td>
    </tr>`;
  };
  const trs = newest.map((b, j) => tr(b) + gap(b, newest[j + 1]));

  view.innerHTML = `
    ${billhead(["Hourly bills", `${num(l.batches.length)} sealed on Solana ${esc(l.cluster)}`, `Ledger ${short(l.ledger)}`, `Program ${short(l.program)}`])}
    <div class="page-head">
      <h1 class="page-title">Every bill, sealed before its outcomes</h1>
      <p class="lede">${counted} of ${l.batches.length} bills count toward the public score${used.length ? `; ${l.batches.length - counted} are left out (${used.map((u) => `${flags.filter((f) => f === u).length} ${u}`).join(", ")})` : ""}. Each strip is a bill's roll in miniature, one mark per pool, best odds first: <span class="sw sw-red" aria-hidden="true"></span>stopped by 24 h, <span class="sw sw-grey" aria-hidden="true"></span>quiet at an interim check.</p>
    </div>
    ${vbox("verify-all", "Verify the whole record", "Reads every bill account and seal transaction on Solana, and recomputes every root and forecast here.", "Not yet checked in this browser")}
    <section class="sec">
      <div class="table-wrap"><table class="batches">
        <thead><tr><th scope="col">Bill</th><th scope="col" class="hide-sm">Sealed, UTC</th><th scope="col" class="num hide-sm">Pools</th><th scope="col" class="strip-cell">Roll</th><th scope="col" class="num">Forecast<span class="hide-sm"> 24 h</span></th><th scope="col" class="num">Trading<span class="hide-sm"> 24 h</span></th><th scope="col" class="hide-sm">Against the range</th></tr></thead>
        <tbody>${trs.slice(0, 48).join("")}</tbody>
      </table></div>
      ${used.length ? `<div class="footnotes">${used.map((u) => `<p><strong>Left out, ${esc(u)}.</strong> ${esc(notes[u])}</p>`).join("")}</div>` : ""}
    </section>`;
  view.querySelector("#verify-all").addEventListener("click", () => runVerifyAll(l));
}

async function runVerify(b, i) {
  const btn = view.querySelector("#verify");
  const out = view.querySelector("#result");
  const actions = view.querySelector(".v-actions");
  btn.disabled = true;
  view.querySelector("#copy-fail-report")?.remove();
  view.querySelectorAll(".roll .n.forged").forEach((n) => n.classList.remove("forged"));
  view.querySelector(".forged-note")?.remove();
  btn.textContent = "Checking…";
  setVerdict("running", "Checking against Solana…", "", 0.06);
  try {
    const model = await get(`models/${b.model_hash}.json`);
    const { checks, levels } = await verifyBatch(b, model, {
      rpc: readerRpc(),
      mainnetRpc: readerMainnetRpc(),
      archiveRpc: ARCHIVE_RPC,
      launches: 20,
      onLaunch: (k, n) => setVerdict("running", "Checking against Solana…", `Reading mainnet pool creation transactions, ${k} of ${n}`, 0.1 + 0.85 * (k / n)),
    });
    const modelFail = checks.some((c) => c.ok === false && c.name === "every forecast follows from its inputs under the model");
    const forged = modelFail ? forgedLeaves(b, model) : [];
    const enriched = enrichChecks(checks, b, model, forged);
    const failedChecks = enriched.filter((c) => c.ok === false);
    const noteChecks = enriched.filter((c) => kindOf(c) === "note");
    const proofHtml =
      i !== null
        ? (() => { const proof = proofFor(levels, i).map(hex); return `<div class="proof"><p><strong>Inclusion proof.</strong> Leaf hash <span class="mono">${hex(levels[0][i])}</span>, then ${proof.length} sorted-pair sibling hashes up to the root.</p><ol class="mono">${proof.map((p) => `<li>${p}</li>`).join("")}</ol></div>`; })()
        : "";
    const note = rpcNote("Read the bill account, the program account and the seal transaction", "the creation transactions of 20 random pools");
    if (failedChecks.length) {
      setVerdict("fail", "Verification failed", tallyOf(enriched), 1);
      const report = [`Bill No. ${b.batch_id} failed verification (${tallyOf(enriched).replace(/<[^>]+>/g, "")})`, ...failedChecks.map((c) => `- ${c.displayName}: ${c.displayDetail}`)].join("\n");
      actions.insertAdjacentHTML("afterbegin", `<button type="button" class="btn btn-red" id="copy-fail-report" data-copy="${esc(report)}" data-label="Copy failure report">Copy failure report</button>`);
      out.innerHTML = checkList(enriched) + proofHtml + note;
      if (forged.length) {
        forged.forEach((f) => view.querySelector(`.roll .n[data-i="${f.idx}"]`)?.classList.add("forged"));
        view.querySelector(".roll-wrap .roll-h")?.insertAdjacentHTML("afterend", `<p class="forged-note"><strong>${forged.length} ${forged.length === 1 ? "forecast does" : "forecasts do"} not follow from the model.</strong> Marked on the roll below.</p>`);
      }
    } else if (enriched.some((c) => c.unchecked)) {
      setVerdict("note", "Checks pass; launch times unread", tallyOf(enriched), 1);
      out.innerHTML = checkList(enriched) + proofHtml + note;
    } else {
      const passCount = enriched.filter((c) => kindOf(c) === "pass").length;
      setVerdict("pass", "Passed", tallyOf(enriched), 1);
      out.innerHTML =
        noteChecks.map((c) => `<p class="v-callout"><strong>Note.</strong> ${detailHtml(c.displayName)}${c.displayDetail ? ` (${detailHtml(c.displayDetail)})` : ""}.</p>`).join("") +
        `<details class="v-log"><summary>Read the ${passCount} checks${noteChecks.length ? ` and ${noteChecks.length} ${noteChecks.length === 1 ? "note" : "notes"}` : ""}</summary>${checkList(enriched)}</details>` +
        proofHtml + note;
    }
    bindRpc(() => runVerify(b, i));
    btn.textContent = "Verify again";
    btn.className = "btn btn-line";
    btn.disabled = false;
  } catch (e) {
    setVerdict("error", "The check could not finish", "", 0);
    out.innerHTML = `<p class="v-note error-msg">${esc(e.message)}</p>`;
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

function forecastsTable(rows, batchId) {
  const status = (r, h) => {
    const o = r.outcome?.[h];
    if (o?.status === "alive") return `<span class="s-alive">Still trading</span>`;
    if (o?.status === "dead") return `<span class="s-dead">Stopped</span>`;
    if (o) return `<span class="muted">Unresolved</span>`;
    const due = r.created_at + h * 3600;
    return `<span class="muted">${due > nowS() ? `Due in ${span(due - nowS())}` : "Checking"}</span>`;
  };
  return `<div class="table-wrap"><table class="fc-table">
    <thead><tr><th scope="col">Pool</th><th scope="col" class="hide-sm">Venue</th><th scope="col" class="hide-sm">Launched, UTC</th><th scope="col" class="num">24 h odds</th><th scope="col">At 24 h</th><th scope="col" class="num hide-sm">72 h odds</th></tr></thead>
    <tbody>${rows
      .map((r) => `<tr><td><a class="pool" href="#/forecast/${batchId}/${r.i}">${label(r)}</a></td><td class="hide-sm muted">${esc(r.dex)}</td><td class="hide-sm mono">${utc(r.created_at).replace(" UTC", "")}</td><td class="num strong">${pctBp(r.p24)}</td><td>${status(r, 24)}</td><td class="num hide-sm">${pctBp(r.p72)}</td></tr>`)
      .join("")}</tbody>
  </table></div>`;
}

async function batchView(id) {
  const [l, b, rows] = await Promise.all([get("ledger.json"), get(`batches/${id}.json`), get(`forecasts/${id}.json`)]);
  const entry = l.batches.find((x) => x.batch_id === id);
  const flag = entry ? flagOf(l, entry) : "";
  const lead = rows.length ? (Math.min(...rows.map((r) => r.created_at)) + 23 * 3600 - b.committed_at) / 3600 : 0;
  const st = batchStats(rows);
  const res = Object.entries(b.resolutions ?? {});

  view.innerHTML = `
    ${billhead([`Hourly bill No.&nbsp;${id}`, `${num(b.count)} pools`, [`Sealed ${utc(b.committed_at)}`, true], `Slot ${num(b.committed_slot)}`, [`<a href="#/batches">All bills</a>`, true]])}
    <div class="bill-top">
      <div class="bill-left">
        ${rows.length ? heroCount(rows, id, { interim: true }) : `<h1 class="kline">Bill No.&nbsp;${id}</h1>`}
        ${flag ? `<p class="flag-tag">Left out of the score: ${esc(flag)}</p>` : ""}
        <p class="lede" data-fail="Verification failed on bill No. ${id}. Treat its ${b.count} forecasts as unproven until the failures below are explained.">${num(b.count)} forecasts, sealed ${lead > 0 ? `${lead.toFixed(1)} h before its first pool reached 24&nbsp;h` : `at ${utc(b.committed_at)}`}.${flag ? ` ${flagNotes(l)[flag]}` : ""}</p>
      </div>
      <div class="bill-right">
        ${vbox("verify", `Verify bill No. ${id}`, "Recomputes the Merkle root and every forecast here, then reads the seal on Solana.", "Not yet checked in this browser")}
        ${rows.length ? `<section class="stair-sec"><h2 class="col-h">Survivors at each check</h2>${staircaseHtml(rows)}</section>` : ""}
      </div>
    </div>

    ${rows.length ? `<div class="bill-body">${rollHtml(rows, id)}</div>` : ""}

    <section class="sec">
      <div class="sec-h"><h2>Sealed on Solana</h2></div>
      <dl class="seal-list">
        <div><dt>Sealed</dt><dd>${utc(b.committed_at)}<br />${ext(explorer("tx", b.sig, l.cluster), "Seal transaction")}</dd></div>
        <div><dt>Slot</dt><dd class="mono">${num(b.committed_slot)}</dd></div>
        ${b.window_end !== b.window_start ? `<div><dt>Window</dt><dd>${utc(b.window_start)} to ${utc(b.window_end)}</dd></div>` : ""}
        <div><dt>Merkle root</dt><dd>${hashBtn(b.root)}</dd></div>
        <div><dt>Bill account</dt><dd>${hashBtn(b.address)}<br />${ext(explorer("address", b.address, l.cluster), "On Solana Explorer")}</dd></div>
        <div><dt>Model</dt><dd>${hashBtn(b.model_hash)}</dd></div>
        ${res.map(([h, r]) => `<div><dt>${h} h outcome</dt><dd>${r.survived} of ${r.resolved} trading, Brier ${(r.brier_e6 / 1e6).toFixed(4)}<br />${ext(explorer("tx", r.sig, l.cluster), "Outcome transaction")}</dd></div>`).join("")}
      </dl>
    </section>

    <section class="sec">
      <div class="sec-h">
        <h2>All ${num(rows.length)} forecasts</h2>
        <div class="switch" role="group" aria-label="Sort order">
          <button type="button" data-sort="odds" aria-pressed="true">Best odds</button>
          <button type="button" data-sort="index" aria-pressed="false">Bill order</button>
        </div>
      </div>
      <div id="rows"></div>
    </section>`;

  view.querySelector("#verify").addEventListener("click", () => runVerify(b, null));
  const draw = (mode) => {
    view.querySelectorAll("[data-sort]").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.sort === mode)));
    const ordered = mode === "odds" ? [...rows].sort((a, c) => c.p24 - a.p24 || a.i - c.i) : [...rows].sort((a, c) => a.i - c.i);
    view.querySelector("#rows").innerHTML = forecastsTable(ordered, id);
  };
  view.querySelectorAll("[data-sort]").forEach((x) => x.addEventListener("click", () => draw(x.dataset.sort)));
  draw("odds");
}

async function forecastView(batchId, i) {
  const [l, b, rows] = await Promise.all([get("ledger.json"), get(`batches/${batchId}.json`), get(`forecasts/${batchId}.json`)]);
  const r = rows.find((x) => x.i === i);
  if (!r) throw new Error("Not found.");
  const lead = r.created_at + 23 * 3600 - b.committed_at;
  const inp = r.inputs;
  const rank = [...rows].sort((a, c) => c.p24 - a.p24 || a.i - c.i).findIndex((x) => x.i === i) + 1;
  const outcome = (h) => {
    const o = r.outcome?.[h];
    if (!o) { const due = r.created_at + h * 3600; return `<p class="o-line muted">${due > nowS() ? `Checked in ${span(due - nowS())}` : "Being checked"}</p>`; }
    const e = o.evidence ?? {};
    if (o.status === "unresolved") return `<p class="o-line">Unresolved: ${esc(e.reason)}. Left out of the score.</p>`;
    return `<p class="o-line ${o.status === "alive" ? "s-alive" : "s-dead"}">${o.status === "alive" ? "Still trading" : "Stopped"} at ${utc(o.at)}</p>`;
  };
  const checks = ["h1", "h6", "h24", "h48", "h72"].filter((c) => r.checks?.[c]);

  view.innerHTML = `
    ${billhead([`Bill No.&nbsp;${batchId}, forecast ${i + 1} of ${num(rows.length)}`, `Rank ${rank} by odds`, esc(r.dex), `Launched ${utc(r.created_at)}`, `<a href="#/batch/${batchId}">Back to bill No.&nbsp;${batchId}</a>`])}
    <div class="fc-head">
      <h1 class="fc-name">${label(r)}</h1>
      ${shown(r.name) ? `<p class="fc-sub">${esc(shown(r.name))}</p>` : ""}
    </div>
    <div class="odds">
      ${[24, 72].map((h) => `<div class="odds-cell"><p class="odds-h">Odds of trading ${h} hours after launch</p><p class="odds-v">${oddsBp(r[`p${h}`])}<span>%</span></p>${r[`p${h}`] > 0 && r[`p${h}`] < 5000 ? `<p class="odds-f">About 1 in ${num(Math.round(10000 / r[`p${h}`]))}</p>` : ""}${outcome(h)}</div>`).join("")}
    </div>
    <div class="fc-grid">
      <section>
        <h2 class="col-h">Inputs at the snapshot</h2>
        <dl class="kv">
          <div><dt>Snapshot</dt><dd>${utc(r.snapshot_at)}, ${Math.round((r.snapshot_at - r.created_at) / 60)} min after launch</dd></div>
          <div><dt>Traded in last 5 / 15 / 30 min</dt><dd>${yn(inp.traded_m5)} / ${yn(inp.traded_m15)} / ${yn(inp.traded_m30)}</dd></div>
          <div><dt>First-hour volume</dt><dd>$${num(inp.vol_first_hour_usd)}</dd></div>
          <div><dt>Sampled</dt><dd>${r.cohort === "active1h" ? "At about one hour old, while still trading" : "At launch"}</dd></div>
        </dl>
        <h2 class="col-h">Trading checks</h2>
        ${checks.length ? `<div class="table-wrap"><table><thead><tr><th scope="col">Check</th><th scope="col">Recorded, UTC</th><th scope="col" class="num">Trades in prior hour</th></tr></thead><tbody>${checks
          .map((c) => { const k = r.checks[c], d = r.checks[`${c}_dest`]; return `<tr><td>Hour ${c.slice(1)}</td><td class="mono">${utc(k.at).replace(" UTC", "")}</td><td class="num">${k.status === "ok" ? num(k.trades) : esc(k.status)}${d && d.status === "ok" ? ` <span class="muted">(+${d.trades} migrated)</span>` : ""}</td></tr>`; })
          .join("")}</tbody></table></div>` : `<p class="muted">No trading checks recorded yet.</p>`}
      </section>
      <section>
        <h2 class="col-h">The sealed leaf</h2>
        <p class="small">Computed ${utc(r.forecast_at)} and sealed in bill No.&nbsp;${batchId} at ${utc(b.committed_at)} (${ext(explorer("tx", b.sig, l.cluster), "transaction")}), ${(lead / 3600).toFixed(1)} hours before the 24&#8209;hour check.</p>
        <pre class="leaf">${esc(b.leaves[i])}</pre>
        ${vbox("verify", "Verify this forecast", "Recomputes this leaf, its Merkle branch and the root, then reads the seal on Solana.", "Not yet checked in this browser")}
        <p class="ext-links">${ext(`https://www.geckoterminal.com/solana/pools/${r.pool}`, "Pool on GeckoTerminal")}${ext(explorer("address", r.mint, "mainnet-beta"), "Token mint on Solana Explorer")}</p>
      </section>
    </div>`;
  view.querySelector("#verify").addEventListener("click", () => runVerify(b, i));
}

async function binView(h, k) {
  const [s, members] = await Promise.all([get("summary.json"), get(`bins/${h}-${k}.json`)]);
  const b = s.calibration[h][k];
  view.innerHTML = `
    ${billhead([`The record, ${h} hours`, `<a href="#/">Back to the scoreboard</a>`])}
    <div class="page-head"><h1 class="page-title">Forecasts of ${pctBp(b.lo_bp)} to ${pctBp(Math.min(b.hi_bp, 10000))}</h1>
    <p class="lede">${num(b.n)} settled forecasts averaged ${pctF(b.mean ?? 0)}; ${num(b.alive ?? 0)} pools (${pctF(b.observed ?? 0)}) were still trading at ${h} hours.</p></div>
    <section class="sec"><div class="table-wrap"><table><thead><tr><th scope="col">Pool</th><th scope="col" class="num">Forecast</th><th scope="col">Outcome</th></tr></thead><tbody>${[...members]
      .sort((a, c) => c[3] - a[3])
      .map(([batch, idx, symbol, p, alive]) => `<tr><td><a class="pool" href="#/forecast/${batch}/${idx}">${esc(shown(symbol) || `Bill No. ${batch}, forecast ${idx + 1}`)}</a></td><td class="num">${pctBp(p)}</td><td>${alive ? '<span class="s-alive">Still trading</span>' : '<span class="s-dead">Stopped</span>'}</td></tr>`)
      .join("")}</tbody></table></div></section>`;
}

async function findView(q) {
  const hits = q ? await get(`index/${q.charCodeAt(0)}.json`).then((m) => m[q] ?? [], () => []) : [];
  if (hits.length === 1) return location.replace(`#/forecast/${hits[0][0]}/${hits[0][1]}`);
  view.innerHTML = hits.length
    ? `${billhead(["Search", `${num(hits.length)} matches`])}<div class="page-head"><h1 class="page-title">${num(hits.length)} forecasts for that address</h1></div><ul class="hits">${hits.map(([b, i]) => `<li><a href="#/forecast/${b}/${i}">Bill No.&nbsp;${b}, forecast ${i + 1}</a></li>`).join("")}</ul>`
    : `${billhead(["Search", "No match"])}<div class="page-head"><h1 class="page-title">Not on any bill</h1><p class="lede">The Actuary forecasts only the pools it samples: the newest pools at launch, and pools still trading at about an hour old. Paste an exact Solana token mint or pool address.</p>${q ? `<p class="searched">Searched for <span class="mono">${esc(q)}</span></p>` : ""}<p class="ext-links"><a href="#/">Scoreboard</a><a href="#/batches">All bills</a></p></div>`;
}

async function methodView() {
  const [s, l] = await Promise.all([get("summary.json"), get("ledger.json")]);
  const m = await get(`models/${s.model.hash}.json`);
  const t24 = m.horizons.h24.trainedOn;
  view.innerHTML = `
    ${billhead(["Method", esc(m.name), `Fitted ${esc(m.createdAt)}`])}
    <div class="page-head"><h1 class="page-title">How a bill is priced, sealed and scored</h1>
    <p class="lede">The model, the on-chain seal, and what checking it in your browser does and does not prove.</p></div>
    <div class="method">
      <section><h2>What is forecast</h2><p>${esc(m.outcome)}</p></section>
      <section><h2>Which pools</h2><p>Every 20 minutes the collector draws two samples of new Solana pools from CoinGecko’s on-chain endpoints: the 40 newest pools at launch, and pools 60 to 72 minutes old that traded in the prior 30 minutes. Each pool gets one forecast, from a snapshot taken about an hour after launch.</p></section>
      <section class="wide"><h2>Inputs and weights</h2><p>${esc(m.inputs)}</p>
        <div class="table-wrap"><table><thead><tr><th scope="col">Feature</th><th scope="col" class="num">24-hour weight</th><th scope="col" class="num">72-hour weight</th></tr></thead><tbody>${m.features.map((f, j) => `<tr><td class="mono">${esc(f)}</td><td class="num">${(m.horizons.h24.coefE6[j] / 1e6).toFixed(3)}</td><td class="num">${(m.horizons.h72.coefE6[j] / 1e6).toFixed(3)}</td></tr>`).join("")}</tbody></table></div>
        <p class="small">${esc(m.name)}, fitted ${esc(m.createdAt)} on ${esc(t24.source)}: ${num(t24.n)} pools, ${num(t24.alive)} still trading at 24 hours. Cross-validated Brier ${(t24.cvBrierE6 / 1e6).toFixed(4)} against ${(t24.baseRateBrierE6 / 1e6).toFixed(4)} for the base rate. For 72 hours, ${esc(m.horizons.h72.trainedOn.method)}.</p></section>
      <section><h2>How a bill is sealed</h2><p>Every hour The Actuary hashes each forecast (pool, mint, launch time, mainnet creation signature, snapshot time, inputs, both probabilities and the model hash) into a Merkle tree and writes the root, the count and the forecast window to Solana ${esc(l.cluster)}. The program stamps each seal with the cluster clock, refuses windows that end in the future, and accepts outcome roots only after 24 or 72 hours have passed.</p>
        <p>Program ${ext(explorer("address", l.program, l.cluster), short(l.program), "mono")}, ledger ${ext(explorer("address", l.ledger, l.cluster), short(l.ledger), "mono")}, model registered in ${ext(explorer("tx", l.models[0]?.sig, l.cluster), "this transaction")}.</p></section>
      <section><h2>What Verify checks</h2><p>Verify on a bill, and Verify the whole record on <a href="#/batches">Batches</a>, run in your browser against a Solana RPC of your choice. They check that the program and ledger match the addresses pinned in <code>actuary-verify.js</code>; that every sealed bill is published and no pool appears twice; that every bill’s leaves hash to the root in its account and seal transaction, with no redeploy since; that every probability follows from its inputs under the sealed model, inside the sealed window; that launch times match the block time of mainnet creation transactions (20 random pools per bill, or 2 per bill across the record); and that outcome counts, Brier scores and the scoreboard follow from the published leaves.</p>
        <p>The command-line check <code>npm run verify -- --data &lt;site-url&gt;/data/</code> reads every creation transaction from archival RPC.</p></section>
      <section class="limits"><h2>What Verify cannot prove</h2><ul><li>That CoinGecko’s trade counts include every on-chain trade. Outcomes follow CoinGecko’s on-chain feed.</li><li>That the program was never changed. It has had no upgrade authority since 14 Dec 2026, which Verify reads from the program account, and Verify fails any bill sealed before the latest deploy. The record still rests on one operator key.</li><li>“Still trading” means at least one trade in the hour before the check. One automated trade is enough.</li><li>Pools dropped by CoinGecko or missed by the collector are marked unresolved and left out of the score.</li><li>Seals live on Solana devnet: they prove the order of events, not money at risk. ${esc(m.name)} was fitted on ${num(t24.alive)} survivors at 24 hours and ${num(m.horizons.h72.trainedOn.alive)} at 72; treat 72&#8209;hour odds as coarse.</li></ul></section>
    </div>`;
}

/* ---------- router ---------- */

async function route() {
  const [, page, ...args] = (location.hash || "#/").split("/");
  const section = !page || page === "bin" ? "#/" : ["batches", "batch", "forecast"].includes(page) ? "#/batches" : page === "method" ? "#/method" : "";
  document.querySelectorAll("nav a").forEach((a) => (a.getAttribute("href") === section ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  try {
    if (!page) await scoreboardView();
    else if (page === "batches") await batchesView();
    else if (page === "batch") await batchView(Number(args[0]));
    else if (page === "forecast") await forecastView(Number(args[0]), Number(args[1]));
    else if (page === "bin") await binView(Number(args[0]), Number(args[1]));
    else if (page === "find") await findView(decodeURIComponent(args.join("/")));
    else if (page === "method") await methodView();
    else throw new Error("Not found.");
  } catch (e) {
    document.querySelectorAll("nav a").forEach((a) => a.removeAttribute("aria-current"));
    view.innerHTML = `${billhead(["Error", esc(location.hash)])}<div class="page-head"><h1 class="page-title">${e.message === "Not found." ? "Nothing at this address" : "This page could not load"}</h1><p class="lede">${e.message === "Not found." ? "No bill, forecast or page lives at this route." : esc(e.message)}</p><p class="ext-links"><a href="#/">Scoreboard</a><a href="#/batches">All bills</a></p></div>`;
  }
  window.scrollTo(0, 0);
}
addEventListener("hashchange", route);

const searchForm = document.getElementById("search");
const searchToggle = document.getElementById("search-toggle");
searchToggle?.addEventListener("click", () => {
  const open = searchForm.classList.toggle("is-open");
  searchToggle.setAttribute("aria-expanded", String(open));
  if (open) searchForm.querySelector("input")?.focus();
});
searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const q = String(new FormData(e.target).get("q") ?? "").trim();
  if (q) {
    searchForm.classList.remove("is-open");
    searchToggle?.setAttribute("aria-expanded", "false");
    location.hash = `#/find/${encodeURIComponent(q)}`;
  }
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  try { await navigator.clipboard.writeText(b.dataset.copy); } catch { document.getElementById("live").textContent = "Copy failed"; return; }
  const orig = b.dataset.label || b.textContent;
  b.textContent = "Copied";
  document.getElementById("live").textContent = "Copied";
  clearTimeout(b.timer);
  b.timer = setTimeout(() => { b.textContent = orig; document.getElementById("live").textContent = ""; }, 1500);
});
route();
