import { canonical, sha256 } from "./merkle.ts";

export type Inputs = {
  dex: string;
  volH1: number;
  volM15: number;
  tradedM5: boolean;
  tradedM15: boolean;
  tradedM30: boolean;
  tradedH1: boolean;
  priceChangeH1: number;
};

export type Model = {
  name: string;
  dexes: string[];
  features: string[];
  horizons: Record<string, { coefE6: number[]; trainedOn: Record<string, string | number> }>;
  outcome: string;
  inputs: string;
  createdAt: string;
};

export const BASE_FEATURES = ["bias", "log_vol_h1", "log_vol_m15", "traded_m5", "traded_m15", "traded_m30", "traded_h1", "price_change_h1"];

export function vector(dexes: string[], x: Inputs): number[] {
  const pc = Math.max(-1, Math.min(5, (Number.isFinite(x.priceChangeH1) ? x.priceChangeH1 : 0) / 100));
  return [
    1,
    Math.log1p(Math.max(0, x.volH1)),
    Math.log1p(Math.max(0, x.volM15)),
    x.tradedM5 ? 1 : 0,
    x.tradedM15 ? 1 : 0,
    x.tradedM30 ? 1 : 0,
    x.tradedH1 ? 1 : 0,
    pc,
    ...dexes.map((d) => (x.dex === d ? 1 : 0)),
  ];
}

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

export function predict(m: Model, horizon: string, x: Inputs): number {
  const coef = m.horizons[horizon].coefE6;
  const v = vector(m.dexes, x);
  return sigmoid(v.reduce((s, xi, i) => s + (xi * coef[i]) / 1e6, 0));
}

export const toBasisPoints = (p: number) => Math.min(9999, Math.max(1, Math.round(p * 10000)));

export const modelHash = (m: Model): string => sha256(canonical(m)).toString("hex");

export function inputsFromPool(attributes: any, dex: string): Inputs {
  const tx = (w: string) => {
    const t = attributes?.transactions?.[w] ?? {};
    return Number(t.buys ?? 0) + Number(t.sells ?? 0);
  };
  return {
    dex,
    volH1: Number(attributes?.volume_usd?.h1 ?? 0),
    volM15: Number(attributes?.volume_usd?.m15 ?? 0),
    tradedM5: tx("m5") > 0,
    tradedM15: tx("m15") > 0,
    tradedM30: tx("m30") > 0,
    tradedH1: tx("h1") > 0,
    priceChangeH1: Number(attributes?.price_change_percentage?.h1 ?? 0),
  };
}

export function inputsFromCandles(candles: number[][], createdAt: number, dex: string): Inputs {
  const end = createdAt + 3600;
  const rows = candles.filter((c) => c[0] >= createdAt - 60 && c[0] < end).sort((a, b) => a[0] - b[0]);
  const vol = (from: number) => rows.filter((c) => c[0] >= from).reduce((s, c) => s + Number(c[5] ?? 0), 0);
  const last = rows.length ? rows[rows.length - 1][0] : -Infinity;
  const open = rows.length ? Number(rows[0][1]) : 0;
  const close = rows.length ? Number(rows[rows.length - 1][4]) : 0;
  return {
    dex,
    volH1: vol(-Infinity),
    volM15: vol(end - 900),
    tradedM5: last >= end - 300,
    tradedM15: last >= end - 900,
    tradedM30: last >= end - 1800,
    tradedH1: rows.length > 0,
    priceChangeH1: open > 0 ? (close / open - 1) * 100 : 0,
  };
}
