import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { FEATURES, inputsFromCandles, modelHash, sigmoid, vector, type Model } from "../src/model.ts";

const OUTCOME =
  "A pool is alive at H hours if CoinGecko reports at least one trade (buy or sell) in the pool during the 60 minutes before a check made at H hours after the pool was created, normally within 20 minutes after H. If a launchpad bonding-curve pool has completed and migrated, trades in its destination pool count instead. A pool CoinGecko no longer returns, or a check that was not made within the window, is left unresolved and excluded from scores.";
const INPUTS =
  "Inputs are read from CoinGecko's pool data in a snapshot taken about 60 minutes after the pool was created, and never more than 15 minutes late: whether the pool had any trade in the last 5, 15 and 30 minutes, and its USD volume since it was created, rounded to whole dollars (CoinGecko's 6-hour volume window, which covers the whole life of a pool this young). Volume enters as three steps: at least $1,000, at least $10,000 and at least $100,000. In the training backfill the same inputs were rebuilt from the pool's 1-minute OHLCV candles for its first 60 minutes.";

const db = openDb(config.dbPath);
const rows = db.prepare("SELECT pool, horizon, created_at, tx_h1_now, dest_tx_h1, ohlcv FROM backfill WHERE ohlcv IS NOT NULL").all() as any[];

function dataset(h: number) {
  const X: number[][] = [];
  const y: number[] = [];
  let followed = 0;
  for (const r of rows) {
    if (r.horizon !== h) continue;
    const candles = JSON.parse(r.ohlcv);
    if (!Array.isArray(candles)) continue;
    X.push(vector(inputsFromCandles(candles, r.created_at)));
    y.push(r.tx_h1_now > 0 || (r.dest_tx_h1 ?? 0) > 0 ? 1 : 0);
    if (r.tx_h1_now === 0 && (r.dest_tx_h1 ?? 0) > 0) followed++;
  }
  return { X, y, followed };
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

function calibration(pred: number[], y: number[]) {
  const edges = [0, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1.0001];
  return edges.slice(0, -1).map((lo, i) => {
    const idx = pred.map((p, k) => [p, k]).filter(([p]) => p >= lo && p < edges[i + 1]).map(([, k]) => k);
    const mean = (v: (k: number) => number) => (idx.length ? +(idx.reduce((s, k) => s + v(k), 0) / idx.length).toFixed(4) : null);
    return { bin: `${lo}-${Math.min(1, edges[i + 1])}`, n: idx.length, meanForecast: mean((k) => pred[k]), observed: mean((k) => y[k]) };
  });
}

const brierOf = (pred: number[], y: number[]) => y.reduce((s, yi, i) => s + (pred[i] - yi) ** 2, 0) / y.length;
const dot = (x: number[], b: number[]) => x.reduce((s, xi, j) => s + xi * b[j], 0);

const d24 = dataset(24);
const rate24 = d24.y.reduce((a, b) => a + b, 0) / d24.y.length;
let best = { lambda: 0, cv: { logloss: Infinity } as any };
for (const lambda of [0.1, 0.3, 1, 3, 10, 30]) {
  const cv = crossValidate(d24.X, d24.y, lambda);
  if (cv.logloss < best.cv.logloss) best = { lambda, cv };
}
const coef24 = fit(d24.X, d24.y, best.lambda);
const base24 = brierOf(d24.y.map(() => rate24), d24.y);

const d72 = dataset(72);
const rate72 = d72.y.reduce((a, b) => a + b, 0) / d72.y.length;
let lo = -10;
let hi = 0;
for (let i = 0; i < 100; i++) {
  const mid = (lo + hi) / 2;
  const mean = d72.X.reduce((s, x) => s + sigmoid(dot(x, coef24) + mid), 0) / d72.X.length;
  if (mean > rate72) hi = mid;
  else lo = mid;
}
const shift = (lo + hi) / 2;
const coef72 = coef24.map((c, j) => (j === 0 ? c + shift : c));
const pred72 = d72.X.map((x) => sigmoid(dot(x, coef72)));

const model: Model = {
  name: "actuary-v0",
  features: FEATURES,
  horizons: {
    h24: {
      coefE6: coef24.map((c) => Math.round(c * 1e6)),
      trainedOn: {
        source: "CoinGecko new_pools pages, Solana pools aged 24.0-24.6 h on 2 Dec 2026, with 1-minute OHLCV for each pool's first hour",
        method: "ridge logistic regression, penalty chosen by 5-fold cross-validated log loss",
        n: d24.y.length,
        alive: d24.y.reduce((a, b) => a + b, 0),
        aliveThroughMigration: d24.followed,
        lambdaE3: Math.round(best.lambda * 1000),
        cvBrierE6: Math.round(best.cv.brier * 1e6),
        baseRateBrierE6: Math.round(base24 * 1e6),
        cvAucE4: Math.round(best.cv.auc * 1e4),
      },
    },
    h72: {
      coefE6: coef72.map((c) => Math.round(c * 1e6)),
      trainedOn: {
        source: "CoinGecko megafilter, Solana pools aged 72-73 h on 2 Dec 2026, with 1-minute OHLCV for each pool's first hour",
        method: "the 24-hour coefficients with the intercept moved so the mean forecast on this sample equals its observed 72-hour survival rate",
        n: d72.y.length,
        alive: d72.y.reduce((a, b) => a + b, 0),
        aliveThroughMigration: d72.followed,
        interceptShiftE6: Math.round(shift * 1e6),
        inSampleBrierE6: Math.round(brierOf(pred72, d72.y) * 1e6),
        baseRateBrierE6: Math.round(brierOf(d72.y.map(() => rate72), d72.y) * 1e6),
      },
    },
  },
  outcome: OUTCOME,
  inputs: INPUTS,
  createdAt: new Date().toISOString().slice(0, 16) + "Z",
};
const modelFile = new URL(`../models/${model.name}.json`, import.meta.url);
if (existsSync(modelFile)) throw new Error(`${model.name} already exists and its hash may be registered on chain; give a new model a new name`);
mkdirSync(new URL("../models", import.meta.url), { recursive: true });
writeFileSync(modelFile, JSON.stringify(model, null, 2) + "\n");
const report = JSON.stringify(
    {
      hash: modelHash(model),
      h24: { n: d24.y.length, alive: model.horizons.h24.trainedOn.alive, followed: d24.followed, lambda: best.lambda, cvBrier: +best.cv.brier.toFixed(5), baseBrier: +base24.toFixed(5), cvAuc: +best.cv.auc.toFixed(3), coef: Object.fromEntries(FEATURES.map((n, i) => [n, +coef24[i].toFixed(3)])), calibration: calibration(best.cv.pred, d24.y) },
      h72: { n: d72.y.length, alive: model.horizons.h72.trainedOn.alive, followed: d72.followed, shift: +shift.toFixed(3), calibration: calibration(pred72, d72.y) },
    },
    null,
    1,
  );
writeFileSync(new URL(`../models/${model.name}.report.json`, import.meta.url), report + "\n");
console.log(report);
