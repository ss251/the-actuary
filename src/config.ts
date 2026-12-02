import { fileURLToPath } from "node:url";

export type Checkpoint = {
  name: string;
  offsetSec: number;
  toleranceSec: number;
  maxLateSec: number;
  tokenInfo: boolean;
};

const root = fileURLToPath(new URL("..", import.meta.url));

const CLUSTER = process.env.ACTUARY_CLUSTER ?? "devnet";
const RPC: Record<string, string> = {
  devnet: "https://api.devnet.solana.com",
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
  localnet: "http://127.0.0.1:8899",
};
if (!RPC[CLUSTER]) throw new Error(`unknown ACTUARY_CLUSTER ${CLUSTER}`);

export const config = {
  cluster: CLUSTER,
  rpcUrl: process.env.ACTUARY_RPC_URL ?? RPC[CLUSTER],
  mainnetRpcUrl: process.env.ACTUARY_MAINNET_RPC_URL ?? RPC["mainnet-beta"],
  programId: "DXdJ14iAQM3daXhY5wLKGsTvsYxPi97kXKoPZsoWiNob",
  authorityKeypair: process.env.ACTUARY_AUTHORITY ?? `${root}keys/authority.json`,
  authorityPubkey: "Enj5TKcvWtuSX4vaQTjqJT36JAv7UFBmVJjyf2Sc4S7r",
  modelPath: process.env.ACTUARY_MODEL ?? `${root}models/current.json`,
  network: "solana",
  dbPath: process.env.ACTUARY_DB ?? `${root}data/actuary.db`,
  tickSec: 15,
  discovery: {
    everySec: 20 * 60,
    pages: [1, 2],
  },
  activeScan: {
    everySec: 20 * 60,
    pages: 10,
    targetAgeSec: 61 * 60,
    minAgeSec: 60 * 60,
    maxAgeSec: 72 * 60,
  },
  checkpoints: [
    { name: "h1", offsetSec: 3600, toleranceSec: 150, maxLateSec: 30 * 60, tokenInfo: true },
    { name: "h6", offsetSec: 6 * 3600, toleranceSec: 20 * 60, maxLateSec: 3 * 3600, tokenInfo: false },
    { name: "h24", offsetSec: 24 * 3600, toleranceSec: 20 * 60, maxLateSec: 48 * 3600, tokenInfo: false },
    { name: "h48", offsetSec: 48 * 3600, toleranceSec: 20 * 60, maxLateSec: 48 * 3600, tokenInfo: false },
    { name: "h72", offsetSec: 72 * 3600, toleranceSec: 20 * 60, maxLateSec: 48 * 3600, tokenInfo: false },
  ] satisfies Checkpoint[],
  budget: {
    softDailyCalls: 4500,
    hardDailyCalls: 6000,
    tokenInfoSample: 0.5,
  },
};
