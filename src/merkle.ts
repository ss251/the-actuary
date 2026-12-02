import { createHash } from "node:crypto";

export function canonical(value: unknown): string {
  if (value === undefined) throw new Error("undefined in canonical JSON");
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isInteger(value)) throw new Error(`non-integer number in canonical JSON: ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

export const sha256 = (...parts: (Uint8Array | string)[]): Buffer => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};

export const leafHash = (record: unknown): Buffer => sha256(Buffer.from([0]), canonical(record));

const nodeHash = (a: Buffer, b: Buffer): Buffer =>
  Buffer.compare(a, b) <= 0 ? sha256(Buffer.from([1]), a, b) : sha256(Buffer.from([1]), b, a);

export function buildTree(leaves: Buffer[]): Buffer[][] {
  if (!leaves.length) throw new Error("empty tree");
  const levels = [leaves];
  while (levels[levels.length - 1].length > 1) {
    const cur = levels[levels.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? nodeHash(cur[i], cur[i + 1]) : cur[i]);
    levels.push(next);
  }
  return levels;
}

export const rootOf = (levels: Buffer[][]): Buffer => levels[levels.length - 1][0];

export function proofFor(levels: Buffer[][], index: number): Buffer[] {
  const proof: Buffer[] = [];
  for (let l = 0; l < levels.length - 1; l++) {
    const sibling = index ^ 1;
    if (sibling < levels[l].length) proof.push(levels[l][sibling]);
    index >>= 1;
  }
  return proof;
}

export function verifyProof(leaf: Buffer, proof: Buffer[], root: Buffer): boolean {
  return proof.reduce((acc, p) => nodeHash(acc, p), leaf).equals(root);
}
