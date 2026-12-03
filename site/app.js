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
const pc = (f) => `${+(f * 100).toFixed(2)}%`;
const num = (n) => n.toLocaleString("en");
const utc = (t) =>
  new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" }) + " UTC";
const hm = (t) => new Date(t * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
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
const copy = (full, text = full) => `<button type="button" class="copy" data-copy="${esc(full)}" aria-label="Copy ${esc(full)}">${esc(text.slice(0, -6))}<span>${esc(text.slice(-6))}</span></button>`;
const hashLike = /\b(?:[1-9A-HJ-NP-Za-km-z]{32,88}|[0-9a-f]{40,})\b/g;
const detailHtml = (d) => esc(d).replace(hashLike, (m) => copy(m, `${m.slice(0, 6)}…${m.slice(-6)}`));
const ring = (bp, st = "", attrs = "") => `<i class="ring ${st}" style="--a:${Math.sqrt(bp / 10000).toFixed(4)}"${attrs} aria-hidden="true"></i>`;
const state = (r, h) => {
  const o = r.outcome?.[h];
  return !o ? "" : o.status === "alive" ? "alive" : o.status === "dead" ? "dead" : "unres";
};
const expected = (rows, h) => rows.reduce((a, r) => a + r[`p${h}`], 0) / 1e4;

const kindOf = (c) => (c.ok === false ? "fail" : c.unchecked ? "unread" : c.ok === null ? "note" : "pass");
const kindWord = { pass: "Pass", fail: "Fail", note: "Note", unread: "Not read" };
const checkList = (checks) =>
  `<ol class="checks">${checks
    .map((c, n) => {
      const kind = kindOf(c);
      return `<li class="is-${kind}" style="--n:${n}"><span class="no" aria-hidden="true">${String(n + 1).padStart(2, "0")}</span><div><span class="name">${detailHtml(c.name)}</span>${c.detail ? `<span class="detail">${detailHtml(c.detail)}</span>` : ""}</div><span class="word">${kindWord[kind]}</span></li>`;
    })
    .join("")}</ol>`;
const tallyOf = (checks) => {
  const n = { pass: 0, fail: 0, note: 0, unread: 0 };
  for (const c of checks) n[kindOf(c)]++;
  const failed = checks.flatMap((c, i) => (kindOf(c) === "fail" ? [String(i + 1).padStart(2, "0")] : []));
  return [n.fail && `${n.fail} failed (${failed.join(", ")})`, n.unread && `${n.unread} not read`, `${n.pass} passed`, n.note && `${n.note} ${n.note === 1 ? "note" : "notes"}`].filter(Boolean).join(", ");
};
const vbox = (id, action, idle) =>
  `<section class="vbox" data-state="idle" data-idle="${idle}" aria-label="Verify"><header><i class="vicon" aria-hidden="true"></i><div class="vtext"><p class="verdict" role="status">Not verified yet</p><p class="tally">${idle}</p></div><button class="primary" id="${id}">${action}</button></header><div id="result"></div></section>`;
function setVerdict(kind, text, tally = "") {
  const box = view.querySelector(".vbox");
  box.dataset.state = kind;
  box.querySelector(".verdict").textContent = text;
  const line = box.querySelector(".tally");
  if (kind !== "running") line.style.minHeight = "";
  else if (!line.style.minHeight) line.style.minHeight = `${line.offsetHeight}px`;
  line.textContent = tally || (kind === "running" ? box.dataset.idle : "");
  const lede = view.querySelector("[data-fail]");
  if (lede) {
    lede.dataset.was ??= lede.innerHTML;
    lede.innerHTML = kind === "fail" ? esc(lede.dataset.fail) : lede.dataset.was;
  }
  const seal = view.querySelector("[data-seal]");
  if (!seal) return;
  seal.className = `pill ${kind === "pass" ? "ok" : kind === "fail" ? "bad" : ""}`;
  seal.textContent = kind === "pass" ? `Verified: ${seal.dataset.seal[0].toLowerCase()}${seal.dataset.seal.slice(1)}` : kind === "fail" ? "Failed verification" : seal.dataset.seal;
}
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
  if (o && o.status === "alive") return '<span class="out alive">still trading</span>';
  if (o && o.status === "dead") return '<span class="out dead">stopped</span>';
  if (o) return `<span class="out unres" title="${esc(o.evidence?.reason)}">unresolved</span>`;
  const due = r.created_at + h * 3600;
  return `<span class="out due">${due > nowS() ? `due in ${span(due - nowS())}` : "checking"}</span>`;
}

function outcomeText(r, h) {
  const o = r.outcome?.[h];
  if (!o) return "";
  const e = o.evidence ?? {};
  if (o.status === "unresolved") return `<p class="small muted">Left out of the score: ${esc(e.reason)}.</p>`;
  const where = e.dest ? ` (its own pool ${e.trades_h1}, the pool it migrated to ${e.dest_trades_h1})` : "";
  return `<p class="small muted">${o.status === "alive" ? "Traded" : "No trades"} in the hour before the check at ${utc(o.at)}${where}.</p>`;
}

function outcomeCell(rows, h) {
  const t = { alive: 0, dead: 0, unres: 0, pending: 0 };
  for (const r of rows) t[state(r, h) || "pending"]++;
  if (!rows.length) return "";
  if (t.pending === rows.length) {
    const first = Math.min(...rows.map((r) => r.created_at)) + h * 3600;
    return `<dd class="wait">${first > nowS() ? `due from <span class="nowrap">${utc(first)}</span>` : "being checked"}</dd>`;
  }
  const rest = [t.dead && `${t.dead} stopped`, t.unres && `${t.unres} unresolved`, t.pending && `${t.pending} to come`].filter(Boolean).join(", ");
  return `<dd>${t.alive}${rest ? `<small class="rest">${rest}</small>` : ""}</dd>`;
}

function forecastRows(rows) {
  if (!rows.length) return '<p class="muted">No forecasts yet.</p>';
  const prob = (r, h) => `<span class="p"><span class="sr">${h} hours: </span><b>${pctBp(r[`p${h}`])}</b>${badge(r, h)}</span>`;
  return `<div class="rows"><div class="rowhead" aria-hidden="true"><span></span><span>Token</span><span class="hide-sm">DEX</span><span class="hide-sm">Launched</span><span class="num">24 h</span><span class="num">72 h</span></div><ol>${rows
    .map(
      (r) =>
        `<li><a class="row" href="#/forecast/${r.batch}/${r.i}">${ring(r.p24, state(r, 24))}<span class="tok"><b>${label(r)}</b><span class="meta show-sm"><span>${esc(r.dex)}</span><span>· ${hm(r.created_at)}</span></span></span><span class="hide-sm">${esc(r.dex)}</span><span class="hide-sm">${utc(r.created_at)}</span>${prob(r, 24)}${prob(r, 72)}</a></li>`,
    )
    .join("")}</ol></div>`;
}

function field(rows, id) {
  const sorted = [...rows].sort((a, b) => b.p24 - a.p24 || a.i - b.i);
  const exp = expected(rows, 24);
  const low = rows.filter((r) => r.p24 < 200).length;
  const high = rows.filter((r) => r.p24 >= 1000).length;
  const settled = rows.some((r) => state(r, 24));
  const t = { alive: 0, dead: 0, unres: 0, pending: 0 };
  for (const r of rows) t[state(r, 24) || "pending"]++;
  const key = (cls, text) => `<span><i class="ring ${cls}" aria-hidden="true"></i>${text}</span>`;
  const html = `<figure class="fieldwrap" data-fid="${id}">
    <div class="field" data-field role="img" aria-label="${rows.length} pools in batch #${id}, one ring each, highest forecast first. ${low} are under 2% and ${high} are 10% or more. The forecasts add up to ${exp.toFixed(1)} pools expected to still be trading at 24 hours.">${sorted.map((r, j) => ring(r.p24, state(r, 24), ` data-j="${j}"`)).join("")}</div>
    <p class="inspect" data-inspect><span class="fine">Point at a ring to see its pool.</span><span class="touch">Tap a ring to see its pool.</span></p>
    <figcaption>${
      settled
        ? `Each ring is one pool. The forecasts added up to ${exp.toFixed(1)} still trading at 24 hours; ${t.pending ? `so far ${t.alive} ${t.alive === 1 ? "is" : "are"}, with ${t.pending} to come` : `${t.alive} ${t.alive === 1 ? "was" : "were"}`}.`
        : `Each ring is one pool. The orange inside is its chance of still trading at 24 hours, drawn to scale: all the orange here would fill ${exp.toFixed(1)} rings.`
    }
      <span class="key">${settled ? key("alive", "still trading") + key("dead", "stopped") + (t.unres ? key("unres", "left out of the score") : "") + (t.pending ? `<span>${ring(1000)}still to come</span>` : "") : [50, 150, 1000, 2500].map((bp) => `<span>${ring(bp)}${pctBp(bp)}</span>`).join("")}</span>
    </figcaption>
  </figure>`;
  const bind = () => {
    const root = view.querySelector(`[data-fid="${id}"]`);
    if (!root) return;
    const f = root.querySelector("[data-field]");
    const out = root.querySelector("[data-inspect]");
    let mouse = false;
    const nearest = (e) => {
      let best = null;
      let d = Infinity;
      for (const el of f.children) {
        const b = el.getBoundingClientRect();
        const q = (b.left + b.width / 2 - e.clientX) ** 2 + (b.top + b.height / 2 - e.clientY) ** 2;
        if (q < d) [best, d] = [el, q];
      }
      return best;
    };
    const show = (el) => {
      if (!el || el.classList.contains("sel")) return;
      f.querySelector(".sel")?.classList.remove("sel");
      el.classList.add("sel");
      const r = sorted[Number(el.dataset.j)];
      out.innerHTML = `<b>${label(r)}</b><span>${esc(r.dex)}</span><span><b>${pctBp(r.p24)}</b> at 24 h ${badge(r, 24)}</span><span><b>${pctBp(r.p72)}</b> at 72 h ${badge(r, 72)}</span><a href="#/forecast/${id}/${r.i}">Open forecast</a>`;
    };
    f.addEventListener("pointerdown", (e) => (mouse = e.pointerType === "mouse"));
    f.addEventListener("pointermove", (e) => e.pointerType === "mouse" && show(nearest(e)));
    f.addEventListener("click", (e) => {
      const el = nearest(e);
      if (mouse && el) location.hash = `#/forecast/${id}/${sorted[Number(el.dataset.j)].i}`;
      else show(el);
    });
  };
  return { html, bind };
}

const LOG_FLOOR = 0.001;
const lx = (v) => Math.max(0, Math.min(1, Math.log10(Math.max(v, LOG_FLOOR) / LOG_FLOOR) / 3)) * 100;
const strip = (f, obs, live, lo, hi) =>
  `<span class="strip" aria-hidden="true"><span class="z">${obs > 0 ? "" : `<i class="ob ${live ? "" : "ghost"}"></i>`}</span><span class="ax">${[0.001, 0.01, 0.1, 1].map((v) => `<i class="g" style="left:${lx(v)}%"></i>`).join("")}${live && hi > lo ? `<i class="rng" style="left:${lx(lo).toFixed(2)}%;width:${(lx(hi) - lx(lo)).toFixed(2)}%"></i>` : ""}<i class="fc" style="left:${lx(f).toFixed(2)}%"></i>${obs > 0 ? `<i class="ob ${live ? "" : "ghost"}" style="left:${lx(obs).toFixed(2)}%"></i>` : ""}</span></span>`;

function calibration(s, h) {
  const live = s.calibration[h].filter((b) => b.n);
  const back = (s.backfill?.[`h${h}`]?.calibration ?? []).filter((b) => b.n && b.meanForecast !== null);
  const head = `<div class="calrow calhead" role="row"><span role="columnheader">Forecast</span><span role="columnheader" class="num">Pools</span><span role="columnheader" class="num">Expected</span><span role="columnheader" class="num">Still trading</span><span class="scale" aria-hidden="true"><span class="z">0</span><span class="ax">${[0.001, 0.01, 0.1, 1].map((v) => `<i style="left:${lx(v)}%">${pc(v)}</i>`).join("")}</span></span></div>`;
  const row = (band, n, exp, act, bar, href) =>
    `<div class="calrow" role="row"><span role="cell">${href ? `<a href="${href}">${band}</a>` : band}</span><span role="cell" class="num">${num(n)}</span><span role="cell" class="num">${exp.toFixed(1)}</span><span role="cell" class="num"><b>${act}</b></span>${bar}</div>`;
  const liveRows = live.map((b) => row(`${pc(b.lo_bp / 1e4)} to ${pc(Math.min(b.hi_bp, 10000) / 1e4)}`, b.n, b.n * b.mean, b.alive, strip(b.mean, b.observed, true, b.lo, b.hi), `#/bin/${h}/${b.k}`)).join("");
  const backRows = back
    .map((b) => {
      const [lo, hi] = b.bin.split("-").map(Number);
      return row(`${pc(lo)} to ${pc(hi)}`, b.n, b.n * b.meanForecast, Math.round(b.n * b.observed), strip(b.meanForecast, b.observed, false));
    })
    .join("");
  return `<div class="cal" role="table" aria-label="Calibration at ${h} hours">${head}
    ${liveRows ? `<div class="calgroup" role="row"><span role="cell">Live forecasts</span></div>${liveRows}` : ""}
    ${backRows ? `<div class="calgroup" role="row"><span role="cell">Backfill: pools from before The Actuary started</span></div>${backRows}` : ""}
  </div>
  <p class="legend"><span><i class="fc"></i>Average forecast</span>${liveRows ? '<span><i class="ob"></i>Share still trading, live (band: 90% range)</span>' : ""}${backRows ? '<span><i class="ob ghost"></i>Share still trading, backfill</span>' : ""}</p>`;
}

function record(s, h) {
  const br = s.brier[h];
  const bf = s.backfill?.[`h${h}`];
  const exp = (bins, mean) => bins.reduce((a, b) => a + (b.n ? b.n * b[mean] : 0), 0);
  const back = bf ? `On ${num(bf.n)} pools from before The Actuary started, the model expected ${exp(bf.calibration, "meanForecast").toFixed(1)} to still be trading at ${h} hours; ${bf.alive} were.` : "";
  const head = br.n
    ? `Across ${num(br.n)} resolved forecasts, The Actuary expected <b>${exp(s.calibration[h], "mean").toFixed(1)}</b> pools to still be trading at ${h} hours. <b>${br.alive}</b> ${br.alive === 1 ? "was" : "were"}.`
    : `No ${h}-hour outcomes yet. ${s.first_outcome_at ? `The first land about ${utc(s.first_outcome_at + (h - 24) * 3600)}${s.first_outcome_at + (h - 24) * 3600 > nowS() ? `, in ${span(s.first_outcome_at + (h - 24) * 3600 - nowS())}` : ""}.` : `The first land ${h} hours after the first batch that passes verification.`}`;
  const note = br.n
    ? `Brier score ${br.model.toFixed(4)}, against ${br.base_rate.toFixed(4)} for always forecasting the backfill base rate of ${pctBp(br.base_rate_bp)}; lower is better. Choose a row to see its forecasts.`
    : `Until then the table shows the backfill. ${back}`;
  return `<p class="verdictline">${head}</p><p class="small muted">${note}</p>`;
}

async function scoreboard() {
  const s = await get("summary.json");
  const lb = s.last_batch;
  const rows = lb ? await get(`forecasts/${lb.batch_id}.json`).catch(() => []) : [];
  const pools = Object.values(s.pools ?? {}).reduce((a, b) => a + b, 0);
  const exp = expected(rows, 24);
  const late = lb && nowS() > s.next_commit_at + 900;
  const f = rows.length ? field(rows, lb.batch_id) : null;
  const l = await get("ledger.json").catch(() => null);
  const then = l ? [...l.batches].reverse().find((b) => b.resolved.includes(24) && !flagOf(l, b) && b.batch_id !== lb?.batch_id) : null;
  const thenRows = then ? await get(`forecasts/${then.batch_id}.json`).catch(() => []) : [];
  const g = thenRows.length ? field(thenRows, then.batch_id) : null;
  const thenAlive = thenRows.filter((r) => state(r, 24) === "alive").length;
  const br = s.brier[24];
  const expAll = s.calibration[24].reduce((a, b) => a + (b.n ? b.n * b.mean : 0), 0);
  view.innerHTML = `
  ${
    lb
      ? `<p class="live ${late ? "late" : ""}"><i aria-hidden="true"></i><span>${late ? `Late: batch <a href="#/batch/${lb.batch_id}">#${lb.batch_id}</a> was committed ${ago(lb.committed_at)}, and the next was due ${utc(s.next_commit_at)}` : `Batch <a href="#/batch/${lb.batch_id}">#${lb.batch_id}</a> committed ${ago(lb.committed_at)}`}</span>${late ? "" : `<span>next commit about ${utc(s.next_commit_at)}</span>`}<span>Solana ${esc(s.cluster)}</span></p>`
      : ""
  }
  <section class="hero">
    <div class="pitch">
      <h1>${rows.length ? `Of the ${num(rows.length)} pools in the latest batch, The Actuary expects <b>${exp < 0.5 ? "fewer than one" : Math.round(exp)}</b> to still be trading tomorrow.` : "Will a new Solana pool still be trading tomorrow?"}</h1>
      <p class="lede">Every hour, The Actuary prices the odds that each new pool it tracks is still trading 24 and 72 hours after launch. It writes each batch of forecasts to Solana before anyone can know the answer, then records what happened.</p>
      ${
        rows.length
          ? `<dl class="score"><div><dt>Expected at 24 hours</dt><dd>${exp.toFixed(1)}<small>of ${num(rows.length)}</small></dd></div><div><dt>Still trading at 24 hours</dt>${outcomeCell(rows, 24)}</div>${br.n ? `<div><dt>All resolved forecasts: expected</dt><dd>${expAll.toFixed(1)}<small>of ${num(br.n)}</small></dd></div><div><dt>All resolved forecasts: still trading</dt><dd>${num(br.alive)}</dd></div>` : ""}</dl>
      <p class="lock"><span class="pill">Locked on Solana ${utc(lb.committed_at)}</span><a class="button" href="#/batch/${lb.batch_id}">Verify batch #${lb.batch_id}</a></p>`
          : ""
      }
    </div>
    ${f ? f.html : ""}
  </section>
  ${
    g
      ? `<section class="band"><div class="split half"><div><h2>A day later</h2>
      <p class="verdictline">Batch <a href="#/batch/${then.batch_id}">#${then.batch_id}</a> was locked on Solana ${ago(then.committed_at)}. Its ${num(thenRows.length)} forecasts added up to <b>${expected(thenRows, 24).toFixed(1)}</b> pools still trading at 24 hours. <b>${thenAlive}</b> ${thenAlive === 1 ? "was" : "were"}.</p>
      <dl class="score"><div><dt>Expected at 24 hours</dt><dd>${expected(thenRows, 24).toFixed(1)}<small>of ${num(thenRows.length)}</small></dd></div><div><dt>Still trading at 24 hours</dt>${outcomeCell(thenRows, 24)}</div></dl>
      <p class="lock"><a class="button quiet" href="#/batch/${then.batch_id}">Verify batch #${then.batch_id}</a></p></div>${g.html}</div></section>`
      : ""
  }
  <section class="band">
    <div class="band-head"><h2>The record</h2><div class="toggle" role="group" aria-label="Horizon">${[24, 72].map((h) => `<button data-h="${h}">${h} hours</button>`).join("")}</div></div>
    <div class="split">
      <div><div id="record"></div><div id="chart"></div></div>
      <dl class="ledger">
        <div><dt>Forecasts committed on chain</dt><dd>${num(s.forecasts)}</dd></div>
        <div><dt>Hourly batches</dt><dd><a href="#/batches">${num(s.batches)}</a></dd></div>
        <div><dt>Pools tracked since 2 Dec</dt><dd>${num(pools)}</dd></div>
        <div><dt>Forecasts resolved at 24 h</dt><dd>${num(s.brier[24].n ?? 0)}</dd></div>
        ${lb ? `<div><dt>Latest commit</dt><dd><a href="#/batch/${lb.batch_id}">Batch #${lb.batch_id}</a>, ${lb.count} forecasts (${ext(explorer("tx", lb.sig, s.cluster), "transaction")})</dd></div>` : ""}
        <div><dt>Model</dt><dd><a href="#/method">${esc(s.model?.name)}</a>, hash <span class="mono">${esc(s.model?.hash.slice(0, 12))}…</span></dd></div>
      </dl>
    </div>
  </section>
  <section class="band"><div class="band-head"><h2>Latest forecasts</h2>${lb ? `<a class="more" href="#/batch/${lb.batch_id}">All ${lb.count} in batch #${lb.batch_id}</a>` : ""}</div>${forecastRows(s.recent)}</section>`;
  f?.bind();
  g?.bind();
  const draw = (h) => {
    view.querySelectorAll("[data-h]").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.h) === h)));
    view.querySelector("#record").innerHTML = record(s, h);
    view.querySelector("#chart").innerHTML = calibration(s, h);
  };
  view.querySelectorAll("[data-h]").forEach((b) => b.addEventListener("click", () => draw(Number(b.dataset.h))));
  draw(24);
}

async function runVerifyAll(l) {
  const btn = view.querySelector("#verify-all");
  const out = view.querySelector("#result");
  btn.disabled = true;
  setVerdict("running", "Checking against Solana…");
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
      onBatch: (b, n) => setVerdict("running", "Checking against Solana…", `Checked ${b.id + 1} of ${n} batches…`),
    });
    const unchecked = batches.filter((b) => b.checks.some((c) => c.unchecked)).length;
    const passed = batches.filter((b) => b.pass).length;
    const failed = checks.some((c) => c.ok === false);
    setVerdict(failed || passed < batches.length ? "fail" : unchecked ? "note" : "pass", `${passed} of ${batches.length} batches pass${unchecked ? `, ${unchecked} without their launch times read here` : ""}${failed ? "; see below" : ""}`, tallyOf(checks));
    out.innerHTML =
      checkList(checks) +
      rpcNote("Every batch account, the program and every commit transaction were read", "the creation transactions of two pools per batch, picked at random in your browser,") +
      '<p class="small muted">Verify on a batch reads the creation transactions of 20 of its pools; npm run verify reads every one.</p>';
    bindRpc(() => runVerifyAll(l));
    btn.textContent = "Verify again";
    btn.className = "secondary";
    btn.disabled = false;
  } catch (e) {
    setVerdict("error", "The check could not finish");
    out.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

const flagOf = (l, b) => {
  if (l.program_deployed_slot && b.committed_slot <= l.program_deployed_slot) return "before upgrade";
  if (!b.launch_proofs) return "launch times unproven";
  if (b.committed_in_time === false) return "committed late";
  return "";
};
const flagNotes = (l) => ({
  "before upgrade": `Committed before the program was last deployed, in slot ${(l.program_deployed_slot ?? 0).toLocaleString("en")}. Nothing on chain shows that the deploy left it unchanged, so it fails verification and is left out of the score.`,
  "launch times unproven": "Committed before each forecast named the transaction that created its pool on mainnet, so its launch times can't be checked. It fails verification and is left out of the score.",
  "committed late": "Holds a pool that was created on mainnet more than 23 hours before the commit, so that pool's 24-hour outcome could already be seen when its forecast was committed. It fails verification and is left out of the score.",
});

function commitStrip(l) {
  const last = l.batches[l.batches.length - 1];
  const first = l.batches[0];
  if (!last) return "";
  const slots = Array(48).fill(null);
  for (const b of l.batches) {
    const k = Math.round((last.committed_at - b.committed_at) / 3600);
    if (k >= 0 && k < 48) slots[47 - k] = b;
  }
  const shownB = slots.filter(Boolean);
  const out = shownB.filter((b) => flagOf(l, b)).length;
  const cells = slots.map((b, j) => {
    if (b) return `<i class="${flagOf(l, b) ? "out" : b.resolved.length > 1 ? "r2" : b.resolved.length ? "r1" : "in"}"></i>`;
    return last.committed_at - (47 - j) * 3600 < first.committed_at ? '<i class="none"></i>' : '<i class="miss"></i>';
  });
  return `<figure class="strip48"><div class="bars" role="img" aria-label="The last 48 hours: ${shownB.length} commits, ${shownB.length - out} that count toward the score and ${out} left out.">${cells.join("")}<i class="next"></i></div>
  <div class="ends"><span>48 hours ago</span>${nowS() > last.committed_at + 4500 ? `<span class="late">next commit was due ${utc(last.committed_at + 3600)}</span>` : `<span>next commit about ${utc(last.committed_at + 3600)}</span>`}</div>
  <figcaption class="legend"><span><i class="in"></i>Counts toward the score</span><span><i class="r1"></i>24-hour outcomes recorded</span><span><i class="r2"></i>72-hour outcomes recorded</span><span><i class="out"></i>Left out</span><span><i class="miss"></i>No commit that hour</span></figcaption></figure>`;
}

async function batchesView() {
  const l = await get("ledger.json");
  const flags = l.batches.map((b) => flagOf(l, b));
  const used = [...new Set(flags.filter(Boolean))];
  const notes = flagNotes(l);
  const counted = flags.filter((f) => !f).length;
  const newest = [...l.batches].reverse();
  const gap = (b, older) => {
    const miss = older ? Math.round((b.committed_at - older.committed_at) / 3600) - 1 : 0;
    if (miss < 1) return "";
    return `<tr class="gap"><td>—</td><td colspan="5">${miss === 1 ? `No commit at about ${utc(b.committed_at - 3600)}` : `No commits for ${miss} hours, ${utc(older.committed_at + 3600)} to ${utc(b.committed_at - 3600)}`}</td></tr>`;
  };
  const tr = (b) => {
    const flag = flagOf(l, b);
    return `<tr><td><a href="#/batch/${b.batch_id}">#${b.batch_id}</a></td><td class="nowrap">${utc(b.committed_at).replace(" UTC", '<span class="hide-sm"> UTC</span>')}</td><td class="num hide-sm">${b.count}</td><td>${flag ? `<span class="flag">no: ${flag}</span>` : '<span class="counts">yes</span>'}</td><td>${b.resolved.length ? b.resolved.map((h) => `${h} h`).join(", ") : '<span class="muted">not yet</span>'}</td><td class="hide-sm">${ext(explorer("tx", b.sig, l.cluster), short(b.sig), "mono")}</td></tr>`;
  };
  const trs = newest.map((b, j) => tr(b) + gap(b, newest[j + 1]));
  view.innerHTML = `<div class="page-head"><h1>Batches</h1>
  <p class="lede">Each hour the agent commits one batch: the Merkle root of that hour's forecasts, written to its ledger on Solana ${esc(l.cluster)}. Ledger ${ext(explorer("address", l.ledger, l.cluster), short(l.ledger), "mono")}, program ${ext(explorer("address", l.program, l.cluster), short(l.program), "mono")}.</p></div>
  <p class="verdictline"><b>${counted}</b> of ${l.batches.length} batches count toward the score.${used.length ? ` ${l.batches.length - counted} ${l.batches.length - counted === 1 ? "is" : "are"} left out: ${used.map((u) => `${flags.filter((f) => f === u).length} ${u}`).join(", ")}.` : ""}</p>
  ${commitStrip(l)}
  ${vbox("verify-all", "Verify the whole record", "Reads every batch account and commit transaction from Solana and recomputes every hash, forecast and score in your browser.")}
  <section class="band"><table class="batches"><thead><tr><th>Batch</th><th>Committed<span class="sm-inline"> (UTC)</span></th><th class="num hide-sm">Forecasts</th><th>In the score</th><th>Outcomes<span class="hide-sm"> recorded</span></th><th class="hide-sm">Transaction</th></tr></thead><tbody>${trs.slice(0, 48).join("")}</tbody></table>${newest.length > 48 ? `<p class="all"><button class="secondary" id="all">Show all ${newest.length} batches</button></p>` : ""}</section>
  ${used.length ? `<div class="footnotes">${used.map((u) => `<p><span class="flag">${u}</span>${notes[u]}</p>`).join("")}</div>` : ""}`;
  view.querySelector("#verify-all").addEventListener("click", () => runVerifyAll(l));
  view.querySelector("#all")?.addEventListener("click", (e) => {
    view.querySelector(".batches tbody").insertAdjacentHTML("beforeend", trs.slice(48).join(""));
    e.target.closest("p").remove();
  });
}

async function runVerify(b, i) {
  const btn = view.querySelector("#verify");
  const out = view.querySelector("#result");
  btn.disabled = true;
  setVerdict("running", "Checking against Solana…");
  try {
    const { checks, levels } = await verifyBatch(b, await get(`models/${b.model_hash}.json`), {
      rpc: readerRpc(),
      mainnetRpc: readerMainnetRpc(),
      archiveRpc: ARCHIVE_RPC,
      launches: 20,
      onLaunch: (k, n) => setVerdict("running", "Checking against Solana…", `Reading creation transactions on mainnet, ${k} of ${n}…`),
    });
    let html = checkList(checks);
    if (i !== null) {
      const proof = proofFor(levels, i).map(hex);
      html += `<p class="small">Merkle proof that this forecast is in the batch: its leaf hash <span class="mono">${hex(levels[0][i])}</span>, then ${proof.length} sibling hashes up to the root. Each step hashes a sorted pair, so the proof shows the forecast is in the batch, not where.</p><ol class="small mono proof">${proof.map((p) => `<li>${p}</li>`).join("")}</ol>`;
    }
    if (checks.some((c) => c.ok === false)) setVerdict("fail", "Some checks failed", tallyOf(checks));
    else if (checks.some((c) => c.unchecked)) setVerdict("note", "Checks pass; launch times not read, try again in a minute", tallyOf(checks));
    else setVerdict("pass", "All checks pass", tallyOf(checks));
    out.innerHTML = html + rpcNote("This page read the batch account, the program and the commit transaction", "the creation transactions of 20 pools, picked at random in your browser (npm run verify reads every one),") + '<p class="small muted">It recomputed every hash, forecast and score in your browser.</p>';
    bindRpc(() => runVerify(b, i));
    btn.textContent = "Verify again";
    btn.className = "secondary";
    btn.disabled = false;
  } catch (e) {
    setVerdict("error", "The check could not finish");
    out.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    btn.textContent = "Try again";
    btn.disabled = false;
  }
}

async function batchView(id) {
  const [l, b, rows] = await Promise.all([get("ledger.json"), get(`batches/${id}.json`), get(`forecasts/${id}.json`)]);
  const res = Object.entries(b.resolutions ?? {});
  const entry = l.batches.find((x) => x.batch_id === id);
  const flag = entry ? flagOf(l, entry) : "";
  const lead = rows.length ? (Math.min(...rows.map((r) => r.created_at)) + 23 * 3600 - b.committed_at) / 3600 : 0;
  const f = rows.length ? field(rows, id) : null;
  view.innerHTML = `<p class="back"><a href="#/batches">← Batches</a></p>
  <div class="title"><h1>Batch #${id}</h1><span class="pill" data-seal="Committed ${utc(b.committed_at)}">Committed ${utc(b.committed_at)}</span>${flag ? `<span class="pill warn">Left out of the score: ${flag}</span>` : ""}</div>
  <p class="lede" data-fail="Verify failed on this batch in your browser. Treat its ${b.count} forecasts as unproven; the failed checks are listed in the Verify box.">${b.count} forecasts, locked on Solana ${lead > 0 ? `${lead.toFixed(1)} hours before the first 24-hour outcome window opened` : `at ${utc(b.committed_at)}`}.${flag ? ` ${flagNotes(l)[flag]}` : ""}</p>
  <div class="split batch">
    ${vbox("verify", "Verify this batch in your browser", "Recomputes every hash, forecast and score in your browser and reads the commit from Solana.")}
    <div>
      <dl class="score"><div><dt>Expected at 24 hours</dt><dd>${expected(rows, 24).toFixed(1)}<small>of ${num(rows.length)}</small></dd></div><div><dt>Still trading at 24 hours</dt>${outcomeCell(rows, 24)}</div></dl>
      <dl class="ledger">
        <div><dt>Committed</dt><dd>${utc(b.committed_at)}, slot ${b.committed_slot.toLocaleString("en")} (${ext(explorer("tx", b.sig, l.cluster), "transaction")})</dd></div>
        <div><dt>Forecasts</dt><dd>${b.count}, made ${utc(b.window_start)}${b.window_end !== b.window_start ? ` to ${utc(b.window_end)}` : ""}</dd></div>
        <div class="long"><dt>Merkle root</dt><dd>${copy(b.root)}</dd></div>
        <div class="long"><dt>Batch account (${ext(explorer("address", b.address, l.cluster), "explorer")})</dt><dd>${copy(b.address)}</dd></div>
        <div class="long"><dt>Model hash</dt><dd>${copy(b.model_hash)}</dd></div>
        ${res
          .map(
            ([h, r]) =>
              `<div><dt>${h}-hour outcomes</dt><dd>${r.resolved} resolved, ${r.survived} still trading, Brier ${(r.brier_e6 / 1e6).toFixed(4)}, recorded ${utc(r.resolved_at)} (${ext(explorer("tx", r.sig, l.cluster), "transaction")})</dd></div>`,
          )
          .join("")}
      </dl>
    </div>
  </div>
  ${f ? `<section class="band"><div class="band-head"><h2>The ${rows.length} pools</h2></div>${f.html}</section>` : ""}
  <section class="band"><div class="band-head"><h2>Forecasts in this batch</h2></div>${forecastRows(rows.map((r) => ({ ...r, batch: id })))}</section>`;
  f?.bind();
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
  const odds = (h, text) =>
    `<div><span class="muted">${text}</span><b>${ring(r[`p${h}`], state(r, h))}${pctBp(r[`p${h}`])}</b>${r[`p${h}`] > 0 && r[`p${h}`] < 5000 ? `<span class="in">about 1 in ${num(Math.round(10000 / r[`p${h}`]))}</span>` : ""}${badge(r, h)}${outcomeText(r, h)}</div>`;
  view.innerHTML = `<p class="back"><a href="#/batch/${batchId}">← Batch #${batchId}</a></p>
  <h1>${label(r)} <span class="sub">${esc(shown(r.name))}</span></h1>
  <p class="lede">${esc(r.dex)} pool launched ${utc(r.created_at)}${r.created_sig ? ` (${ext(explorer("tx", r.created_sig, "mainnet-beta"), "creation transaction")})` : ""}. ${r.cohort === "active1h" ? "Sampled at about one hour old, because it was still trading." : "Sampled at launch."}</p>
  <div class="big">
    ${odds(24, "Chance it is still trading 24 hours after launch")}
    ${odds(72, "… and 72 hours after launch")}
  </div>
  <div class="split even">
    <section><h2>What the agent saw at hour one</h2>
      <dl class="ledger">
        <div><dt>Snapshot</dt><dd>${utc(r.snapshot_at)}, ${Math.round((r.snapshot_at - r.created_at) / 60)} minutes after launch</dd></div>
        <div><dt>Traded in the last 5, 15, 30 min</dt><dd>${yn(inp.traded_m5)}, ${yn(inp.traded_m15)}, ${yn(inp.traded_m30)}</dd></div>
        <div><dt>Volume since launch</dt><dd>$${inp.vol_first_hour_usd.toLocaleString("en")}</dd></div>
      </dl>
      <h2>Checks since</h2>${checksTable(r)}
    </section>
    <section><h2>Proof</h2>
      <p>Forecast made ${utc(r.forecast_at)} and committed in batch #${batchId} at ${utc(b.committed_at)} (${ext(explorer("tx", b.sig, l.cluster), "transaction")}), ${(lead / 3600).toFixed(1)} hours before the 24-hour outcome window opened. The committed record:</p>
      <p class="small mono proof">${esc(b.leaves[i])}</p>
      ${vbox("verify", "Verify in your browser", "Recomputes every hash, forecast and score in your browser and reads the commit from Solana.")}
    </section>
  </div>
  <p class="small links">${ext(`https://www.geckoterminal.com/solana/pools/${r.pool}`, "Pool on GeckoTerminal")} · ${ext(explorer("address", r.mint, "mainnet-beta"), "Token on Solana Explorer")}</p>`;
  view.querySelector("#verify").addEventListener("click", () => runVerify(b, i));
}

async function binView(h, k) {
  const [s, members] = await Promise.all([get("summary.json"), get(`bins/${h}-${k}.json`)]);
  const b = s.calibration[h][k];
  view.innerHTML = `<p class="back"><a href="#/">← Scoreboard</a></p>
  <h1>Forecasts of ${pctBp(b.lo_bp)} to ${pctBp(Math.min(b.hi_bp, 10000))} at ${h} hours</h1>
  <p class="lede">${b.n} resolved forecasts averaged ${pctF(b.mean ?? 0)}; ${b.alive ?? 0} of those pools (${pctF(b.observed ?? 0)}) were still trading at ${h} hours.</p>
  <section class="band"><table><thead><tr><th>Token</th><th class="num">Forecast</th><th>Outcome</th></tr></thead><tbody>${[...members]
    .sort((a, c) => c[3] - a[3])
    .map(
      ([batch, i, symbol, p, alive]) =>
        `<tr><td><a href="#/forecast/${batch}/${i}">${esc(shown(symbol) || `batch ${batch}, forecast ${i + 1}`)}</a></td><td class="num">${pctBp(p)}</td><td>${alive ? '<span class="out alive">still trading</span>' : '<span class="out dead">stopped</span>'}</td></tr>`,
    )
    .join("")}</tbody></table></section>`;
}

async function findView(q) {
  const hits = q ? await get(`index/${q.charCodeAt(0)}.json`).then((m) => m[q] ?? [], () => []) : [];
  if (hits.length === 1) return location.replace(`#/forecast/${hits[0][0]}/${hits[0][1]}`);
  view.innerHTML = hits.length
    ? `<h1>${hits.length} forecasts</h1><section class="band"><ul class="hits">${hits.map(([b, i]) => `<li><a href="#/forecast/${b}/${i}">Batch #${b}, forecast ${i + 1}</a></li>`).join("")}</ul></section>`
    : `<h1>No forecast for that address</h1><p class="lede">The Actuary forecasts only the pools it samples: the newest pools at launch, and pools still trading at about one hour old. Search by token mint or pool address.</p>${q ? `<p class="small muted">You searched for <span class="mono">${esc(q)}</span>.</p>` : ""}`;
}

async function methodView() {
  const [s, l] = await Promise.all([get("summary.json"), get("ledger.json")]);
  const m = await get(`models/${s.model.hash}.json`);
  const t24 = m.horizons.h24.trainedOn;
  view.innerHTML = `<h1>Method</h1>
  <div class="prose">
  <section><h2>What is forecast</h2><p>${esc(m.outcome)}</p></section>
  <section><h2>Which pools</h2><p>Two samples of new Solana pools from CoinGecko's on-chain data, taken every 20 minutes: the 40 newest pools, sampled at launch, and pools 60 to 72 minutes old that traded in the last 30 minutes, sampled while still trading. Each pool gets one forecast, made from a snapshot taken about an hour after launch.</p></section>
  <section><h2>Inputs and model</h2><p>${esc(m.inputs)}</p>
    <table><thead><tr><th>Feature</th><th class="num">24-hour weight</th><th class="num">72-hour weight</th></tr></thead><tbody>${m.features
      .map((f, j) => `<tr><td class="mono">${esc(f)}</td><td class="num">${(m.horizons.h24.coefE6[j] / 1e6).toFixed(3)}</td><td class="num">${(m.horizons.h72.coefE6[j] / 1e6).toFixed(3)}</td></tr>`)
      .join("")}</tbody></table>
    <p class="small muted">${esc(m.name)}, fitted ${esc(m.createdAt)} on ${esc(t24.source)}: ${t24.n} pools, ${t24.alive} still trading at 24 hours. Cross-validated Brier ${(t24.cvBrierE6 / 1e6).toFixed(4)} against ${(t24.baseRateBrierE6 / 1e6).toFixed(4)} for the base rate. For 72 hours, ${esc(m.horizons.h72.trainedOn.method)}.</p>
  </section>
  <section><h2>How the record is kept</h2>
    <p>Every hour the agent hashes each forecast (pool, mint, launch time and the mainnet transaction that created the pool, snapshot time, inputs, both probabilities and the model hash) into a Merkle tree and commits the root, the count and the forecast window to its ledger on Solana ${esc(l.cluster)}. The program stamps each commit with the cluster clock, refuses a window that ends in the future, and accepts the outcomes for a horizon only once 24 or 72 hours have passed since the commit. Outcomes go on chain the same way, once per horizon: the root of one outcome record per forecast, the number resolved, the number still trading and the Brier score.</p>
    <p>Program ${ext(explorer("address", l.program, l.cluster), short(l.program), "mono")}, ledger ${ext(explorer("address", l.ledger, l.cluster), short(l.ledger), "mono")}, model registered in ${ext(explorer("tx", l.models[0]?.sig, l.cluster), "this transaction")}.</p>
  </section>
  <section class="wide"><h2>What Verify checks</h2>
    <div class="proves"><div>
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
    </div>
    <aside><h3>What Verify can't check</h3><ul>
      <li>What happened to the pools: outcomes are the agent's reading of CoinGecko's on-chain data.</li>
      <li>That the program stays as it is. It can still be upgraded; Verify shows by which key, and fails any batch committed before the last deploy.</li>
    </ul></aside></div>
  </section>
  <section><h2>Limits</h2><ul>
    <li>"Still trading" means at least one trade in the hour before the check. A single bot trade counts.</li>
    <li>All market data comes from CoinGecko's on-chain endpoints. A pool CoinGecko stops returning, or a check the collector missed, is left unresolved and kept out of the score.</li>
    <li>The record is on devnet: it proves when each forecast was committed, not that money was at stake.</li>
    <li>${esc(m.name)} learned from ${t24.alive} surviving pools at 24 hours and ${m.horizons.h72.trainedOn.alive} at 72 hours, so treat its 72-hour odds as rough.</li>
  </ul></section>
  </div>`;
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
    else throw new Error("Not found.");
  } catch (e) {
    document.querySelectorAll("nav a").forEach((a) => a.removeAttribute("aria-current"));
    view.innerHTML = `<h1>${e.message === "Not found." ? "Nothing at this address" : "This page could not load"}</h1><p class="lede">${e.message === "Not found." ? "There is no batch, forecast or page here." : esc(e.message)}</p><p class="links"><a href="#/">Scoreboard</a> · <a href="#/batches">Batches</a></p>`;
  }
  window.scrollTo(0, 0);
}

addEventListener("hashchange", route);
document.getElementById("search").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = String(new FormData(e.target).get("q") ?? "").trim();
  if (q) location.hash = `#/find/${encodeURIComponent(q)}`;
});
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
  } catch {
    document.getElementById("live").textContent = "Copy failed";
    return;
  }
  b.classList.add("copied");
  document.getElementById("live").textContent = "Copied";
  clearTimeout(b.timer);
  b.timer = setTimeout(() => {
    b.classList.remove("copied");
    document.getElementById("live").textContent = "";
  }, 1500);
});
route();
