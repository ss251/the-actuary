import { canonical, sha256 } from "./merkle.ts";

export type Inputs = {
  traded_m5: number;
  traded_m15: number;
  traded_m30: number;
  vol_first_hour_usd: number;
};

export type Model = {
  name: string;
  features: string[];
  horizons: Record<string, { coefE6: number[]; trainedOn: Record<string, string | number> }>;
  outcome: string;
  inputs: string;
  createdAt: string;
};

export const FEATURES = [
  "bias",
  "traded_m5",
  "traded_m15",
  "traded_m30",
  "vol_first_hour_ge_1k",
  "vol_first_hour_ge_10k",
  "vol_first_hour_ge_100k",
];

export const vector = (x: Inputs): number[] => [
  1,
  x.traded_m5,
  x.traded_m15,
  x.traded_m30,
  x.vol_first_hour_usd >= 1e3 ? 1 : 0,
  x.vol_first_hour_usd >= 1e4 ? 1 : 0,
  x.vol_first_hour_usd >= 1e5 ? 1 : 0,
];

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

export function predict(m: Model, horizon: string, x: Inputs): number {
  const coef = m.horizons[horizon].coefE6;
  return sigmoid(vector(x).reduce((s, xi, i) => s + (xi * coef[i]) / 1e6, 0));
}

export const toBasisPoints = (p: number) => Math.min(9999, Math.max(1, Math.round(p * 10000)));

export const modelHash = (m: Model): string => sha256(canonical(m)).toString("hex");

const tradedIn = (attributes: any, w: string) => {
  const t = attributes?.transactions?.[w] ?? {};
  return Number(t.buys ?? 0) + Number(t.sells ?? 0) > 0 ? 1 : 0;
};

export const inputsFromPool = (attributes: any): Inputs => ({
  traded_m5: tradedIn(attributes, "m5"),
  traded_m15: tradedIn(attributes, "m15"),
  traded_m30: tradedIn(attributes, "m30"),
  vol_first_hour_usd: Math.round(Number(attributes?.volume_usd?.h6 ?? 0)),
});

export function inputsFromCandles(candles: number[][], createdAt: number): Inputs {
  const end = createdAt + 3600;
  const rows = candles.filter((c) => c[0] >= createdAt - 60 && c[0] < end);
  const last = rows.length ? Math.max(...rows.map((c) => c[0])) : -Infinity;
  return {
    traded_m5: last >= end - 300 ? 1 : 0,
    traded_m15: last >= end - 900 ? 1 : 0,
    traded_m30: last >= end - 1800 ? 1 : 0,
    vol_first_hour_usd: Math.round(rows.reduce((s, c) => s + Number(c[5] ?? 0), 0)),
  };
}
