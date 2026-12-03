import { DEVNET_RPC, BROWSER_MAINNET_RPC, ARCHIVE_RPC, ARCHIVE_PER_MINUTE, verifyBatch, verifyRecord, proofFor, hex } from "./actuary-verify.js";

const view = document.getElementById("view");
const cache = new Map();
const get = (path) => {
  if (!cache.has(path))
    cache.set(
      path,
      fetch(`data/${path}`, { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(r.status === 404 ? "Not found." : `Could not load ${path} (${r.status}).`);
        return r.json();
      }),
    );
  return cache.get(path);
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pctBp = (bp) => `${(bp / 100).toFixed(bp < 100 ? 2 : 1)}%`;
const pctF = (f) => `${(f * 100).toFixed(f < 0.01 ? 2 : 1)}%`;
const utc = (t) =>
  new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
const span = (s) => (s >= 5400 ? `${Math.round(s / 3600)} h` : `${Math.max(1, Math.round(s / 60))} min`);
const ago = (t) => {
  const s = Date.now() / 1000 - t;
  return s < 90 ? "just now" : `${span(s)} ago`;
};
const nowS = () => Math.floor(Date.now() / 1000);
const short = (a) => (a && a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : (a ?? ""));
const explorer = (kind, id, cluster) => `https://explorer.solana.com/${kind}/${id}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
const ext = (href, text, cls = "") => `<a href="${href}" target="_blank" rel="noopener" class="${cls}">${text}</a>`;
const slur = /n[i1]gg|f[a@]gg|k[i1]ke\b|ch[i1]nk|\bsp[i1]c\b|retard|tr[a@]nn(y|ie)|\bcoons?\b|wetback|\bg[o0]{2}k/i;
const shown = (name) => (name && !slur.test(name) ? name : "");
const label = (r) => esc(shown(r.symbol) || shown(r.name) || short(r.pool));
const yn = (v) => (v ? "yes" : "no");
const readerRpc = () => localStorage.getItem("actuary.rpc") || DEVNET_RPC;
const readerMainnetRpc = () => localStorage.getItem("actuary.mainnetRpc") || BROWSER_MAINNET_RPC;
const pie = (bp) => `<i class="pie" style="--p:${(bp / 100).toFixed(2)}" aria-hidden="true"></i>`;
const hashLike = /\b(?:[1-9A-HJ-NP-Za-km-z]{32,88}|[0-9a-f]{40,})\b/g;
const detailHtml = (d) => esc(d).replace(hashLike, (m) => `<code title="${m}">${m.slice(0, 6)}…${m.slice(-6)}</code>`);
const checkList = (checks) =>
  `<ul class="checks">${checks
    .map((c) => {
      const kind = c.ok === false ? "fail" : c.ok === null ? "note" : "pass";
      return `<li class="${kind}"><span class="icon" aria-hidden="true"></span><div><span class="name"><span class="sr">${{ pass: "Passed", fail: "Failed", note: "Note" }[kind]}: </span>${esc(c.name)}</span>${c.detail ? `<span class="detail">${detailHtml(c.detail)}</span>` : ""}</div></li>`;
    })
    .join("")}</ul>`;
const statusLine = (kind, text) => `<p class="status ${kind}" role="status">${esc(text)}</p>`;
const rpcNote = (what, launches) =>
  `<p class="small muted">${what} from ${esc(readerRpc())} (<a href="#" id="rpc">use another</a>), and ${launches} from ${esc(readerMainnetRpc())} (<a href="#" id="mainnet-rpc">use another</a>), or, for pools that endpoint keeps no record of, from Tatum's archive at ${esc(ARCHIVE_RPC)}, which allows ${ARCHIVE_PER_MINUTE} reads a minute without a key. The program and ledger it checks against are fixed in actuary-verify.js, not read from the published files.</p>`;
function bindRpc(rerun) {
  for (const [id, key, cluster, fallback] of [["rpc", "actuary.rpc", "devnet", DEVNET_RPC], ["mainnet-rpc", "actuary.mainnetRpc", "mainnet", BROWSER_MAINNET_RPC]])
    view.querySelector(`#${id}`)?.addEventListener("click", (e) => {
      e.preventDefault();
      const url = prompt(`Solana ${cluster} RPC endpoint to check against:`, localStorage.getItem(key) || fallback);
      if (url === null) return;
      if (url.trim()) localStorage.setItem(key, url.trim());
      else localStorage.removeItem(key);
      rerun();
    });
}

function badge(r, h) {
  const o = r.outcome?.[h];
  if (o && o.status === "alive") return '<span class="badge alive">still trading</span>';
  if (o && o.status === "dead") return '<span class="badge dead">stopped</span>';
  if (o) return `<span class="badge unresolved" title="${esc(o.evidence?.reason)}">unresolved</span>`;
  const due = r.created_at + h * 3600;
  return `<span class="due">${due > nowS() ? `due in ${span(due - nowS())}` : "checking"}</span>`;
}

function outcomeText(r, h) {
  const o = r.outcome?.[h];
  if (!o) return "";
  const e = o.evidence ?? {};
  if (o.status === "unresolved") return `<p class="small muted">Left out of the score: ${esc(e.reason)}.</p>`;
  const where = e.dest ? ` (its own pool ${e.trades_h1}, the pool it migrated to ${e.dest_trades_h1})` : "";
  return `<p class="small muted">${o.status === "alive" ? "Traded" : "No trades"} in the hour before the check at ${utc(o.at)}${where}.</p>`;
}

function forecastTable(rows) {
  if (!rows.length) return '<p class="muted">No forecasts yet.</p>';
  const prob = (r, h) => `<td class="num"><span class="prob"><span>${pie(r[`p${h}`])}${pctBp(r[`p${h}`])}</span>${badge(r, h)}</span></td>`;
  return `<table><thead><tr><th>Token</th><th class="hide-sm">DEX</th><th class="hide-sm">Launched</th><th class="num">24 h</th><th class="num">72 h</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr><td><a href="#/forecast/${r.batch}/${r.i}">${label(r)}</a></td><td class="hide-sm">${esc(r.dex)}</td><td class="hide-sm">${utc(r.created_at)}</td>${prob(r, 24)}${prob(r, 72)}</tr>`,
    )
    .join("")}</tbody></table>`;
}

const radius = (n) => Math.max(4, Math.min(18, 3 + Math.sqrt(n) * 1.6));

function chart(bins, ghost, h) {
  const pts = bins.filter((b) => b.n);
  const gh = (ghost ?? []).filter((b) => b.n && b.meanForecast !== null);
  const maxV = Math.max(0.2, ...pts.map((b) => Math.max(b.mean, b.hi)), ...gh.map((b) => Math.max(b.meanForecast, b.observed)));
  const top = Math.min(1, Math.ceil(maxV * 10) / 10);
  const step = top <= 0.3 ? 0.05 : 0.1;
  const [Wd, Ht, L, R, T, B] = matchMedia("(max-width: 600px)").matches ? [372, 340, 58, 12, 10, 48] : [560, 460, 58, 18, 14, 50];
  const x = (v) => (L + (v / top) * (Wd - L - R)).toFixed(1);
  const y = (v) => (Ht - B - (v / top) * (Ht - T - B)).toFixed(1);
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  const tick = (v) => `${Math.round(v * 100)}%`;
  return `<svg viewBox="0 0 ${Wd} ${Ht}" class="chart" role="img" aria-label="Calibration chart: forecast chance against the share of pools still trading at ${h} hours">
    ${ticks
      .map(
        (v) => `<line x1="${x(v)}" y1="${y(0)}" x2="${x(v)}" y2="${y(top)}" class="grid"/><line x1="${x(0)}" y1="${y(v)}" x2="${x(top)}" y2="${y(v)}" class="grid"/>
        <text x="${x(v)}" y="${Ht - B + 18}" class="tick" text-anchor="middle">${tick(v)}</text><text x="${L - 8}" y="${Number(y(v)) + 4}" class="tick" text-anchor="end">${tick(v)}</text>`,
      )
      .join("")}
    <line x1="${x(0)}" y1="${y(0)}" x2="${x(top)}" y2="${y(top)}" class="diag"/>
    <text x="${(L + Wd - R) / 2}" y="${Ht - 10}" class="axis" text-anchor="middle">Forecast chance of still trading at ${h} hours</text>
    <text transform="translate(16 ${(T + Ht - B) / 2}) rotate(-90)" class="axis" text-anchor="middle">Share that was still trading</text>
    ${gh
      .map(
        (b) =>
          `<circle cx="${x(b.meanForecast)}" cy="${y(b.observed)}" r="${radius(b.n)}" class="ghost"><title>Backfill: ${b.n} pools, average forecast ${pctF(b.meanForecast)}, ${pctF(b.observed)} still trading</title></circle>`,
      )
      .join("")}
    ${pts
      .map(
        (b) =>
          `<a href="#/bin/${h}/${b.k}"><line x1="${x(b.mean)}" y1="${y(b.lo)}" x2="${x(b.mean)}" y2="${y(b.hi)}" class="err"/><circle cx="${x(b.mean)}" cy="${y(b.observed)}" r="${radius(b.n)}" class="dot"><title>${b.n} forecasts averaging ${pctF(b.mean)}; ${b.alive} still trading (${pctF(b.observed)})</title></circle></a>`,
      )
      .join("")}
  </svg>`;
}

async function scoreboard() {
  const s = await get("summary.json");
  const pools = Object.values(s.pools ?? {}).reduce((a, b) => a + b, 0);
  view.innerHTML = `
  <section class="hero">
    <h1>Will a new Solana pool still be trading tomorrow?</h1>
    <p class="lede">Every hour, The Actuary prices the odds that each new pool it tracks is still trading 24 and 72 hours after launch. It writes each batch of forecasts to Solana before anyone can know the answer, then records what happened. The chart shows how often its forecasts came true.</p>
  </section>
  <div class="grid2">
    <section class="card">
      <div class="chart-head"><h2>Calibration</h2><div class="toggle">${[24, 72].map((h) => `<button data-h="${h}">${h} hours</button>`).join(" ")}</div></div>
      <div id="chart"></div>
      <div class="legend"><span><i style="background:var(--accent)"></i>Live forecasts (bar: 90% range)</span><span><i style="border:2px solid var(--ghost)"></i>Backfill check before launch</span><span><i class="dash"></i>Perfect calibration</span></div>
      <p id="chart-note" class="small muted"></p>
    </section>
    <section>
      <div class="stats">
        <div class="stat"><b>${s.forecasts.toLocaleString("en")}</b><span>forecasts committed on chain</span></div>
        <div class="stat"><b>${s.batches.toLocaleString("en")}</b><span>hourly batches</span></div>
        <div class="stat"><b>${pools.toLocaleString("en")}</b><span>pools tracked since 2 Dec</span></div>
        <div class="stat"><b>${(s.brier[24].n ?? 0).toLocaleString("en")}</b><span>forecasts resolved at 24 h</span></div>
      </div>
      <div class="card">
        <h2>Latest commit</h2>
        ${
          s.last_batch
            ? `<p>Batch <a href="#/batch/${s.last_batch.batch_id}">#${s.last_batch.batch_id}</a>: ${s.last_batch.count} forecasts, committed ${ago(s.last_batch.committed_at)} (${ext(explorer("tx", s.last_batch.sig, s.cluster), "transaction")}).</p>`
            : '<p class="muted">No batch yet.</p>'
        }
        <p class="small muted">Next commit about ${utc(s.next_commit_at)}. Model <a href="#/method">${esc(s.model?.name)}</a>, hash <span class="mono">${esc(s.model?.hash.slice(0, 12))}…</span></p>
      </div>
    </section>
  </div>
  <section class="card"><h2>Latest forecasts</h2>${forecastTable(s.recent)}</section>`;
  const draw = (h) => {
    view.querySelectorAll("[data-h]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.h) === h)));
    view.querySelector("#chart").innerHTML = chart(s.calibration[h], s.backfill?.[`h${h}`]?.calibration, h);
    const br = s.brier[h];
    view.querySelector("#chart-note").innerHTML = br.n
      ? `${br.n.toLocaleString("en")} forecasts resolved; ${br.alive} of those pools were still trading. Brier score ${br.model.toFixed(4)}, against ${br.base_rate.toFixed(4)} for always forecasting the backfill base rate of ${pctBp(br.base_rate_bp)}; lower is better. Click a dot to see its forecasts.`
      : `No ${h}-hour outcomes yet; ${s.first_outcome_at ? `the first land about ${utc(s.first_outcome_at + (h - 24) * 3600)}` : `the first land ${h} hours after the first batch that passes verification`}. Until then the hollow circles show how the model did on pools from before launch.`;
  };
  view.querySelectorAll("[data-h]").forEach((b) => b.addEventListener("click", () => draw(Number(b.dataset.h))));
  draw(24);
}

async function runVerifyAll(l) {
  const btn = view.querySelector("#verify-all");
  const out = view.querySelector("#result");
  btn.disabled = true;
  btn.textContent = "Checking against Solana…";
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
      onBatch: (b, n) => (btn.textContent = `Checked ${b.id + 1} of ${n} batches…`),
    });
    const unchecked = batches.filter((b) => b.checks.some((c) => c.unchecked)).length;
    const passed = batches.filter((b) => b.pass).length;
    const failed = checks.some((c) => c.ok === false);
    out.innerHTML =
      statusLine(failed || passed < batches.length ? "fail" : unchecked ? "note" : "pass", `${passed} of ${batches.length} batches pass${unchecked ? `, ${unchecked} without their launch times read here` : ""}${failed ? "; see below" : ""}`) +
      checkList(checks) +
      rpcNote("Every batch account, the program and every commit transaction were read", "the creation transactions of two pools per batch, picked at random in your browser,") +
      '<p class="small muted">Verify on a batch reads the creation transactions of 20 of its pools; npm run verify reads every one.</p>';
    out.closest("section")?.removeAttribute("hidden");
    bindRpc(() => runVerifyAll(l));
    btn.textContent = "Verify again";
    btn.className = "secondary";
    btn.disabled = false;
  } catch (e) {
    out.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    out.closest("section")?.removeAttribute("hidden");
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

async function batchesView() {
  const l = await get("ledger.json");
  const early = (b) => l.program_deployed_slot && b.committed_slot <= l.program_deployed_slot;
  const unproven = (b) => !early(b) && !b.launch_proofs;
  const late = (b) => !early(b) && !unproven(b) && b.committed_in_time === false;
  const notes = [
    [early, "before upgrade", `Committed before the program was last deployed, in slot ${(l.program_deployed_slot ?? 0).toLocaleString("en")}. Nothing on chain shows that the deploy left it unchanged, so it fails verification and is left out of the score.`],
    [unproven, "launch times unproven", "Committed before each forecast named the transaction that created its pool on mainnet, so its launch times can't be checked. It fails verification and is left out of the score."],
    [late, "committed late", "Holds a pool that was created on mainnet more than 23 hours before the commit, so that pool's 24-hour outcome could already be seen when its forecast was committed. It fails verification and is left out of the score."],
  ].filter(([marked]) => l.batches.some(marked));
  view.innerHTML = `<div class="page-head"><div><h1>Batches</h1>
  <p class="lede">Each hour the agent commits one batch: the Merkle root of that hour's forecasts, written to its ledger on Solana ${esc(l.cluster)}. Ledger ${ext(explorer("address", l.ledger, l.cluster), short(l.ledger), "mono")}, program ${ext(explorer("address", l.program, l.cluster), short(l.program), "mono")}.</p></div><button class="primary" id="verify-all">Verify the whole record</button></div>
  <section class="card" hidden><div id="result"></div></section>
  <section class="card"><table><thead><tr><th>Batch</th><th>Committed</th><th class="num hide-sm">Forecasts</th><th>Outcomes recorded</th><th class="hide-sm">Transaction</th></tr></thead><tbody>${[...l.batches]
    .reverse()
    .map(
      (b) =>
        `<tr><td><a href="#/batch/${b.batch_id}">#${b.batch_id}</a>${early(b) ? ' <span class="badge unresolved">before upgrade</span>' : unproven(b) ? ' <span class="badge unresolved">launch times unproven</span>' : late(b) ? ' <span class="badge unresolved">committed late</span>' : ""}</td><td>${utc(b.committed_at)}</td><td class="num hide-sm">${b.count}</td><td>${b.resolved.length ? b.resolved.map((h) => `${h} h`).join(", ") : '<span class="muted">not yet</span>'}</td><td class="hide-sm">${ext(explorer("tx", b.sig, l.cluster), short(b.sig), "mono")}</td></tr>`,
    )
    .join("")}</tbody></table></section>
  ${notes.length ? `<div class="footnotes">${notes.map(([, name, text]) => `<p><span class="badge unresolved">${name}</span>${text}</p>`).join("")}</div>` : ""}`;
  view.querySelector("#verify-all").addEventListener("click", () => runVerifyAll(l));
}

async function runVerify(b, i) {
  const btn = view.querySelector("#verify");
  const out = view.querySelector("#result");
  btn.disabled = true;
  btn.textContent = "Checking against Solana…";
  try {
    const { checks, levels } = await verifyBatch(b, await get(`models/${b.model_hash}.json`), {
      rpc: readerRpc(),
      mainnetRpc: readerMainnetRpc(),
      archiveRpc: ARCHIVE_RPC,
      launches: 20,
      onLaunch: (k, n) => (btn.textContent = `Reading creation transactions on mainnet, ${k} of ${n}…`),
    });
    let html = checkList(checks);
    if (i !== null) {
      const proof = proofFor(levels, i).map(hex);
      html += `<p class="small">Merkle proof that this forecast is in the batch: its leaf hash <span class="mono">${hex(levels[0][i])}</span>, then ${proof.length} sibling hashes up to the root. Each step hashes a sorted pair, so the proof shows the forecast is in the batch, not where.</p><ol class="small mono proof">${proof.map((p) => `<li>${p}</li>`).join("")}</ol>`;
    }
    const status = checks.some((c) => c.ok === false)
      ? statusLine("fail", "Some checks failed")
      : checks.some((c) => c.unchecked)
        ? statusLine("note", "Checks pass; launch times not read, try again in a minute")
        : statusLine("pass", "All checks pass");
    out.innerHTML = status + html + rpcNote("This page read the batch account, the program and the commit transaction", "the creation transactions of 20 pools, picked at random in your browser (npm run verify reads every one),") + '<p class="small muted">It recomputed every hash, forecast and score in your browser.</p>';
    bindRpc(() => runVerify(b, i));
    btn.textContent = "Verify again";
    btn.className = "secondary";
    btn.disabled = false;
  } catch (e) {
    out.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

async function batchView(id) {
  const [l, b, rows] = await Promise.all([get("ledger.json"), get(`batches/${id}.json`), get(`forecasts/${id}.json`)]);
  const res = Object.entries(b.resolutions ?? {});
  view.innerHTML = `<p class="back"><a href="#/batches">← Batches</a></p><h1>Batch #${id}</h1>
  <section class="card"><dl class="kv">
    <dt>Committed</dt><dd>${utc(b.committed_at)}, slot ${b.committed_slot.toLocaleString("en")} (${ext(explorer("tx", b.sig, l.cluster), "transaction")})</dd>
    <dt>Forecasts</dt><dd>${b.count}, made ${utc(b.window_start)}${b.window_end !== b.window_start ? ` to ${utc(b.window_end)}` : ""}</dd>
    <dt>Merkle root</dt><dd class="mono">${b.root}</dd>
    <dt>Batch account</dt><dd>${ext(explorer("address", b.address, l.cluster), b.address, "mono")}</dd>
    <dt>Model hash</dt><dd class="mono">${b.model_hash}</dd>
    ${res
      .map(
        ([h, r]) =>
          `<dt>${h}-hour outcomes</dt><dd>${r.resolved} resolved, ${r.survived} still trading, Brier ${(r.brier_e6 / 1e6).toFixed(4)}, recorded ${utc(r.resolved_at)} (${ext(explorer("tx", r.sig, l.cluster), "transaction")})</dd>`,
      )
      .join("")}
  </dl>
  <p><button class="primary" id="verify">Verify this batch in your browser</button></p><div id="result"></div></section>
  <section class="card"><h2>Forecasts in this batch</h2>${forecastTable(rows.map((r) => ({ ...r, batch: id })))}</section>`;
  view.querySelector("#verify").addEventListener("click", () => runVerify(b, null));
}

function checksTable(r) {
  const cps = ["h1", "h6", "h24", "h48", "h72"].filter((c) => r.checks?.[c]);
  if (!cps.length) return '<p class="muted">No checks yet.</p>';
  return `<table><thead><tr><th>Check</th><th>Taken</th><th class="num">Trades in the hour before</th></tr></thead><tbody>${cps
    .map((c) => {
      const k = r.checks[c];
      const d = r.checks[`${c}_dest`];
      const moved = d && d.status === "ok" ? ` <span class="small muted">+ ${d.trades} in the pool it migrated to</span>` : "";
      return `<tr><td class="nowrap">Hour ${c.slice(1)}</td><td>${utc(k.at)}</td><td class="num">${k.status === "ok" ? k.trades : esc(k.status)}${moved}</td></tr>`;
    })
    .join("")}</tbody></table>`;
}

async function forecastView(batchId, i) {
  const [l, b, rows] = await Promise.all([get("ledger.json"), get(`batches/${batchId}.json`), get(`forecasts/${batchId}.json`)]);
  const r = rows.find((x) => x.i === i);
  if (!r) throw new Error("Not found.");
  const lead = r.created_at + 23 * 3600 - b.committed_at;
  const inp = r.inputs;
  view.innerHTML = `<p class="back"><a href="#/batch/${batchId}">← Batch #${batchId}</a></p>
  <h1>${label(r)} <span class="muted" style="font-weight:400">${esc(shown(r.name))}</span></h1>
  <p class="lede">${esc(r.dex)} pool launched ${utc(r.created_at)}${r.created_sig ? ` (${ext(explorer("tx", r.created_sig, "mainnet-beta"), "creation transaction")})` : ""}. ${r.cohort === "active1h" ? "Sampled at about one hour old, because it was still trading." : "Sampled at launch."}</p>
  <div class="big">
    <div><span class="muted">Chance it is still trading 24 hours after launch</span><b>${pie(r.p24)}${pctBp(r.p24)}</b>${badge(r, 24)}${outcomeText(r, 24)}</div>
    <div><span class="muted">… and 72 hours after launch</span><b>${pie(r.p72)}${pctBp(r.p72)}</b>${badge(r, 72)}${outcomeText(r, 72)}</div>
  </div>
  <div class="grid2">
    <section class="card"><h2>What the agent saw at hour one</h2>
      <dl class="kv">
        <dt>Snapshot</dt><dd>${utc(r.snapshot_at)}, ${Math.round((r.snapshot_at - r.created_at) / 60)} minutes after launch</dd>
        <dt>Traded in the last 5, 15, 30 min</dt><dd>${yn(inp.traded_m5)}, ${yn(inp.traded_m15)}, ${yn(inp.traded_m30)}</dd>
        <dt>Volume since launch</dt><dd>$${inp.vol_first_hour_usd.toLocaleString("en")}</dd>
      </dl>
      <h2 style="margin-top:18px">Checks since</h2>${checksTable(r)}
    </section>
    <section class="card"><h2>Proof</h2>
      <p>Forecast made ${utc(r.forecast_at)} and committed in batch #${batchId} at ${utc(b.committed_at)} (${ext(explorer("tx", b.sig, l.cluster), "transaction")}), ${(lead / 3600).toFixed(1)} hours before the 24-hour outcome window opened. The committed record:</p>
      <p class="small mono proof">${esc(b.leaves[i])}</p>
      <p><button class="primary" id="verify">Verify in your browser</button></p><div id="result"></div>
    </section>
  </div>
  <p class="small">${ext(`https://www.geckoterminal.com/solana/pools/${r.pool}`, "Pool on GeckoTerminal")} · ${ext(explorer("address", r.mint, "mainnet-beta"), "Token on Solana Explorer")}</p>`;
  view.querySelector("#verify").addEventListener("click", () => runVerify(b, i));
}

async function binView(h, k) {
  const [s, members] = await Promise.all([get("summary.json"), get(`bins/${h}-${k}.json`)]);
  const b = s.calibration[h][k];
  view.innerHTML = `<p class="back"><a href="#/">← Scoreboard</a></p>
  <h1>Forecasts of ${pctBp(b.lo_bp)} to ${pctBp(Math.min(b.hi_bp, 10000))} at ${h} hours</h1>
  <p class="lede">${b.n} resolved forecasts averaged ${pctF(b.mean ?? 0)}; ${b.alive ?? 0} of those pools (${pctF(b.observed ?? 0)}) were still trading at ${h} hours.</p>
  <section class="card"><table><thead><tr><th>Token</th><th class="num">Forecast</th><th>Outcome</th></tr></thead><tbody>${[...members]
    .sort((a, c) => c[3] - a[3])
    .map(
      ([batch, i, symbol, p, alive]) =>
        `<tr><td><a href="#/forecast/${batch}/${i}">${esc(shown(symbol) || `batch ${batch}, forecast ${i + 1}`)}</a></td><td class="num">${pctBp(p)}</td><td>${alive ? '<span class="badge alive">still trading</span>' : '<span class="badge dead">stopped</span>'}</td></tr>`,
    )
    .join("")}</tbody></table></section>`;
}

async function findView(q) {
  const hits = q ? await get(`index/${q.charCodeAt(0)}.json`).then((m) => m[q] ?? [], () => []) : [];
  if (hits.length === 1) return location.replace(`#/forecast/${hits[0][0]}/${hits[0][1]}`);
  view.innerHTML = hits.length
    ? `<h1>${hits.length} forecasts</h1><section class="card"><ul>${hits.map(([b, i]) => `<li><a href="#/forecast/${b}/${i}">Batch #${b}, forecast ${i + 1}</a></li>`).join("")}</ul></section>`
    : `<h1>No forecast for that address</h1><p class="lede">The Actuary forecasts only the pools it samples: the newest pools at launch, and pools still trading at about one hour old. Search by token mint or pool address.</p>`;
}

async function methodView() {
  const [s, l] = await Promise.all([get("summary.json"), get("ledger.json")]);
  const m = await get(`models/${s.model.hash}.json`);
  const t24 = m.horizons.h24.trainedOn;
  view.innerHTML = `<h1>Method</h1>
  <section class="card"><h2>What is forecast</h2><p>${esc(m.outcome)}</p></section>
  <section class="card"><h2>Which pools</h2><p>Two samples of new Solana pools from CoinGecko's on-chain data, taken every 20 minutes: the 40 newest pools, sampled at launch, and pools 60 to 72 minutes old that traded in the last 30 minutes, sampled while still trading. Each pool gets one forecast, made from a snapshot taken about an hour after launch.</p></section>
  <section class="card"><h2>Inputs and model</h2><p>${esc(m.inputs)}</p>
    <table><thead><tr><th>Feature</th><th class="num">24-hour weight</th><th class="num">72-hour weight</th></tr></thead><tbody>${m.features
      .map((f, j) => `<tr><td class="mono">${esc(f)}</td><td class="num">${(m.horizons.h24.coefE6[j] / 1e6).toFixed(3)}</td><td class="num">${(m.horizons.h72.coefE6[j] / 1e6).toFixed(3)}</td></tr>`)
      .join("")}</tbody></table>
    <p class="small muted">${esc(m.name)}, fitted ${esc(m.createdAt)} on ${esc(t24.source)}: ${t24.n} pools, ${t24.alive} still trading at 24 hours. Cross-validated Brier ${(t24.cvBrierE6 / 1e6).toFixed(4)} against ${(t24.baseRateBrierE6 / 1e6).toFixed(4)} for the base rate. For 72 hours, ${esc(m.horizons.h72.trainedOn.method)}.</p>
  </section>
  <section class="card"><h2>How the record is kept</h2>
    <p>Every hour the agent hashes each forecast (pool, mint, launch time and the mainnet transaction that created the pool, snapshot time, inputs, both probabilities and the model hash) into a Merkle tree and commits the root, the count and the forecast window to its ledger on Solana ${esc(l.cluster)}. The program stamps each commit with the cluster clock, refuses a window that ends in the future, and accepts the outcomes for a horizon only once 24 or 72 hours have passed since the commit. Outcomes go on chain the same way, once per horizon: the root of one outcome record per forecast, the number resolved, the number still trading and the Brier score.</p>
    <p>Program ${ext(explorer("address", l.program, l.cluster), short(l.program), "mono")}, ledger ${ext(explorer("address", l.ledger, l.cluster), short(l.ledger), "mono")}, model registered in ${ext(explorer("tx", l.models[0]?.sig, l.cluster), "this transaction")}.</p>
  </section>
  <section class="card"><h2>What Verify checks</h2>
    <p>Verify on a batch, and Verify the whole record on the <a href="#/batches">Batches</a> page, run in your browser against a Solana RPC you choose. They check that:</p>
    <ul>
      <li>the program and ledger are The Actuary's, fixed in the verifier rather than read from the published files;</li>
      <li>every batch on chain is published, and each pool is forecast once;</li>
      <li>each batch's leaves hash to the root in its account and in its commit transaction, and the program has not been redeployed since the commit;</li>
      <li>every forecast follows from its inputs under the committed model and was made inside the committed window;</li>
      <li>every launch time is the block time of the transaction that created the pool on Solana mainnet (Verify on a batch reads 20 pools picked at random, and Verify the whole record two per batch; pools from before the last day or so come from an archive that allows five reads a minute, so on an older batch fewer are read, and the result says how many);</li>
      <li>every outcome count and Brier score, and the scoreboard, follow from the published records.</li>
    </ul>
    <p>The same checks run from the repository with <code>npm run verify -- --data &lt;this site's address&gt;/data/</code>, which reads every creation transaction from Solana's archival endpoint at a little under one a second; add <code>--launches 20</code> to read 20 per batch.</p>
    <p>They can't check what happened to the pools: outcomes are the agent's reading of CoinGecko's on-chain data. The program can still be upgraded; Verify shows by which key, and fails any batch committed before the last deploy.</p>
  </section>
  <section class="card"><h2>Limits</h2><ul>
    <li>"Still trading" means at least one trade in the hour before the check. A single bot trade counts.</li>
    <li>All market data comes from CoinGecko's on-chain endpoints. A pool CoinGecko stops returning, or a check the collector missed, is left unresolved and kept out of the score.</li>
    <li>The record is on devnet: it proves when each forecast was committed, not that money was at stake.</li>
    <li>${esc(m.name)} learned from ${t24.alive} surviving pools at 24 hours and ${m.horizons.h72.trainedOn.alive} at 72 hours, so treat its 72-hour odds as rough.</li>
  </ul></section>`;
}

async function route() {
  const [, page, ...args] = (location.hash || "#/").split("/");
  const section = !page || page === "bin" ? "#/" : ["batches", "batch", "forecast"].includes(page) ? "#/batches" : page === "method" ? "#/method" : "";
  document.querySelectorAll("nav a").forEach((a) => (a.getAttribute("href") === section ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  try {
    if (!page) await scoreboard();
    else if (page === "batches") await batchesView();
    else if (page === "batch") await batchView(Number(args[0]));
    else if (page === "forecast") await forecastView(Number(args[0]), Number(args[1]));
    else if (page === "bin") await binView(Number(args[0]), Number(args[1]));
    else if (page === "find") await findView(decodeURIComponent(args.join("/")));
    else if (page === "method") await methodView();
    else view.innerHTML = '<p>Not found.</p>';
  } catch (e) {
    view.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
  window.scrollTo(0, 0);
}

addEventListener("hashchange", route);
document.getElementById("search").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = String(new FormData(e.target).get("q") ?? "").trim();
  if (q) location.hash = `#/find/${encodeURIComponent(q)}`;
});
route();
