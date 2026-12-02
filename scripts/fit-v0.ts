import { mkdirSync, writeFileSync } from "node:fs";
import { config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { BASE_FEATURES, inputsFromCandles, modelHash, sigmoid, vector, type Model } from "../src/model.ts";

const DEXES = ["pump-fun", "pumpswap", "meteora-dbc", "meteora-damm-v2", "raydium-launchlab", "letsbonk-fun"];
const OUTCOME =
  "A pool is alive at H hours if CoinGecko reports at least one trade (buy or sell) in the pool during the 60 minutes before a check made at H hours after the pool was created, normally within 20 minutes after H. If a launchpad bonding-curve pool has completed and migrated, trades in its destination pool count instead. A pool CoinGecko no longer returns, or a check that was not made within the window, is left unresolved and excluded from scores.";
const INPUTS =
  "Inputs are read once, about 60 minutes after the pool is created, from CoinGecko's pool data: USD volume over the last 60 and 15 minutes, whether any trade happened in the last 5, 15, 30 and 60 minutes, the 1-hour price change, and the DEX. In the training backfill the same inputs were rebuilt from the pool's 1-minute OHLCV candles for its first 60 minutes.";

const db = openDb(config.dbPath);
const rows = db.prepare("SELECT pool, horizon, dex, created_at, tx_h1_now, ohlcv FROM backfill WHERE ohlcv IS NOT NULL").all() as any[];

function dataset(h: number) {
  const X: number[][] = [];
  const y: number[] = [];
  for (const r of rows) {
    if (r.horizon !== h) continue;
    const candles = JSON.parse(r.ohlcv);
    if (!Array.isArray(candles)) continue;
    X.push(vector(DEXES, inputsFromCandles(candles, r.created_at, r.dex ?? "other")));
    y.push(r.tx_h1_now > 0 ? 1 : 0);
  }
  return { X, y };
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function fit(X: number[][], y: number[], lambda: number): number[] {
  const d = X[0].length;
  const rate = Math.min(0.999, Math.max(0.001, y.reduce((a, b) => a + b, 0) / y.length));
  let b = new Array(d).fill(0);
  b[0] = Math.log(rate / (1 - rate));
  for (let it = 0; it < 100; it++) {
    const g = new Array(d).fill(0);
    const H = Array.from({ length: d }, () => new Array(d).fill(0));
    X.forEach((x, i) => {
      const p = sigmoid(x.reduce((s, xi, j) => s + xi * b[j], 0));
      const w = p * (1 - p);
      for (let j = 0; j < d; j++) {
        g[j] += (y[i] - p) * x[j];
        for (let k = 0; k < d; k++) H[j][k] += w * x[j] * x[k];
      }
    });
    for (let j = 1; j < d; j++) {
      g[j] -= lambda * b[j];
      H[j][j] += lambda;
    }
    H[0][0] += 1e-9;
    const step = solve(H, g);
    b = b.map((v, j) => v + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return b;
}

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

function auc(p: number[], y: number[]): number {
  const pos = p.filter((_, i) => y[i] === 1);
  const neg = p.filter((_, i) => y[i] === 0);
  let s = 0;
  for (const a of pos) for (const b of neg) s += a > b ? 1 : a === b ? 0.5 : 0;
  return pos.length && neg.length ? s / (pos.length * neg.length) : NaN;
}

function crossValidate(X: number[][], y: number[], lambda: number, folds = 5) {
  const r = rng(42);
  const order = X.map((_, i) => i).sort(() => r() - 0.5);
  const pred = new Array(y.length).fill(0);
  for (let f = 0; f < folds; f++) {
    const test = new Set(order.filter((_, k) => k % folds === f));
    const tr = order.filter((i) => !test.has(i));
    const b = fit(tr.map((i) => X[i]), tr.map((i) => y[i]), lambda);
    for (const i of test) pred[i] = sigmoid(X[i].reduce((s, xi, j) => s + xi * b[j], 0));
  }
  const eps = 1e-6;
  const logloss = -y.reduce((s, yi, i) => s + yi * Math.log(pred[i] + eps) + (1 - yi) * Math.log(1 - pred[i] + eps), 0) / y.length;
  const brier = y.reduce((s, yi, i) => s + (pred[i] - yi) ** 2, 0) / y.length;
  return { pred, logloss, brier, auc: auc(pred, y) };
}

const model: Model = {
  name: "actuary-v0",
  dexes: DEXES,
  features: [...BASE_FEATURES, ...DEXES.map((d) => `dex_${d}`)],
  horizons: {},
  outcome: OUTCOME,
  inputs: INPUTS,
  createdAt: new Date().toISOString().slice(0, 16) + "Z",
};
const report: Record<string, unknown> = {};
for (const h of [24, 72]) {
  const { X, y } = dataset(h);
  const positives = y.reduce((a, b) => a + b, 0);
  const rate = positives / y.length;
  const baseBrier = y.reduce((s, yi) => s + (rate - yi) ** 2, 0) / y.length;
  let best = { lambda: 0, cv: { logloss: Infinity } as any };
  for (const lambda of [0.3, 1, 3, 10, 30]) {
    const cv = crossValidate(X, y, lambda);
    if (cv.logloss < best.cv.logloss) best = { lambda, cv };
  }
  const coef = fit(X, y, best.lambda);
  const bins = [0, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0001].slice(0, -1).map((lo, i, a) => {
    const hi = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0001][i];
    const idx = best.cv.pred.map((p: number, k: number) => [p, k]).filter(([p]: number[]) => p >= lo && p < hi).map(([, k]: number[]) => k);
    return { bin: `${lo}-${hi > 1 ? 1 : hi}`, n: idx.length, meanForecast: idx.length ? +(idx.reduce((s: number, k: number) => s + best.cv.pred[k], 0) / idx.length).toFixed(4) : null, observed: idx.length ? +(idx.reduce((s: number, k: number) => s + y[k], 0) / idx.length).toFixed(4) : null };
  });
  model.horizons[`h${h}`] = {
    coefE6: coef.map((c) => Math.round(c * 1e6)),
    trainedOn: {
      source: h === 24 ? "new_pools pages, pools aged 24.0-24.6 h on 2 Dec 2026" : "megafilter, pools aged 72-73 h on 2 Dec 2026",
      n: y.length,
      alive: positives,
      lambdaE3: Math.round(best.lambda * 1000),
      cvBrierE6: Math.round(best.cv.brier * 1e6),
      baseRateBrierE6: Math.round(baseBrier * 1e6),
      cvAucE4: Math.round(best.cv.auc * 1e4),
    },
  };
  report[`h${h}`] = { n: y.length, alive: positives, rate: +rate.toFixed(4), lambda: best.lambda, cvLogloss: +best.cv.logloss.toFixed(4), cvBrier: +best.cv.brier.toFixed(5), baseBrier: +baseBrier.toFixed(5), cvAuc: +best.cv.auc.toFixed(3), coef: Object.fromEntries(model.features.map((f, i) => [f, +coef[i].toFixed(3)])), calibration: bins };
}
mkdirSync(new URL("../models", import.meta.url), { recursive: true });
const hash = modelHash(model);
writeFileSync(new URL(`../models/${model.name}.json`, import.meta.url), JSON.stringify(model, null, 2) + "\n");
console.log(JSON.stringify({ hash, report }, null, 1));
