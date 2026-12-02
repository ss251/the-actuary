import { fileURLToPath } from "node:url";

export type Checkpoint = {
  name: string;
  offsetSec: number;
  toleranceSec: number;
  maxLateSec: number;
  tokenInfo: boolean;
};

const root = fileURLToPath(new URL("..", import.meta.url));

export const config = {
  cluster: process.env.ACTUARY_CLUSTER ?? "devnet",
  network: "solana",
  dbPath: process.env.ACTUARY_DB ?? `${root}data/actuary.db`,
  tickSec: 15,
  discovery: {
    everySec: 20 * 60,
    pages: [1, 2],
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
  },
};
