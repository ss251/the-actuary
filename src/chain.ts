import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { config } from "./config.ts";

const DISC = {
  initLedger: [91, 194, 32, 83, 92, 206, 54, 67],
  registerModel: [111, 236, 93, 31, 195, 210, 142, 125],
  commitBatch: [27, 234, 100, 224, 134, 31, 168, 142],
  resolveBatch: [157, 196, 198, 86, 44, 157, 79, 85],
  ledger: [43, 41, 21, 213, 180, 176, 95, 32],
  model: [152, 221, 247, 122, 185, 125, 223, 151],
  batch: [156, 194, 70, 44, 22, 88, 137, 44],
};

export const PROGRAM_ID = new PublicKey(config.programId);

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const i64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(n));
  return b;
};
const u64 = (n: number | bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

export type Resolution = { outcomesRoot: Buffer; resolved: number; survived: number; brierE6: number; resolvedAt: number };
export type BatchAccount = {
  address: string;
  batchId: number;
  root: Buffer;
  modelHash: Buffer;
  count: number;
  windowStart: number;
  windowEnd: number;
  committedAt: number;
  committedSlot: number;
  resolutions: Resolution[];
};

function decodeBatch(address: PublicKey, d: Buffer): BatchAccount {
  const res = (o: number): Resolution => ({
    outcomesRoot: Buffer.from(d.subarray(o, o + 32)),
    resolved: d.readUInt32LE(o + 32),
    survived: d.readUInt32LE(o + 36),
    brierE6: d.readUInt32LE(o + 40),
    resolvedAt: Number(d.readBigInt64LE(o + 44)),
  });
  return {
    address: address.toBase58(),
    batchId: Number(d.readBigUInt64LE(40)),
    root: Buffer.from(d.subarray(48, 80)),
    modelHash: Buffer.from(d.subarray(80, 112)),
    count: d.readUInt32LE(112),
    windowStart: Number(d.readBigInt64LE(116)),
    windowEnd: Number(d.readBigInt64LE(124)),
    committedAt: Number(d.readBigInt64LE(132)),
    committedSlot: Number(d.readBigUInt64LE(140)),
    resolutions: [res(148), res(200)],
  };
}

export class Chain {
  conn: Connection;
  authority: Keypair | null;
  authorityKey: PublicKey;
  ledger: PublicKey;

  constructor(opts: { readOnly?: boolean } = {}) {
    this.conn = new Connection(config.rpcUrl, "confirmed");
    this.authority = opts.readOnly
      ? null
      : Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(config.authorityKeypair, "utf8"))));
    this.authorityKey = this.authority ? this.authority.publicKey : new PublicKey(config.authorityPubkey);
    this.ledger = PublicKey.findProgramAddressSync([Buffer.from("ledger"), this.authorityKey.toBuffer()], PROGRAM_ID)[0];
  }

  modelPda(hash: Buffer): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("model"), this.ledger.toBuffer(), hash], PROGRAM_ID)[0];
  }

  batchPda(id: number): PublicKey {
    return PublicKey.findProgramAddressSync([Buffer.from("batch"), this.ledger.toBuffer(), u64(id)], PROGRAM_ID)[0];
  }

  // An address counts as holding one of the program's accounts only when the program owns it and it starts with that
  // account's discriminator. Anyone can send lamports to a PDA before the program creates it; that leaves a
  // system-owned account there, which the program's init still accepts, so it is treated as absent.
  private async programAccount(address: PublicKey, discriminator: number[]): Promise<Buffer | null> {
    const acc = await this.conn.getAccountInfo(address);
    return acc && acc.owner.equals(PROGRAM_ID) && acc.data.subarray(0, 8).equals(Buffer.from(discriminator)) ? acc.data : null;
  }

  async getLedger(): Promise<{ batchCount: number; modelCount: number } | null> {
    const d = await this.programAccount(this.ledger, DISC.ledger);
    return d ? { batchCount: Number(d.readBigUInt64LE(40)), modelCount: d.readUInt32LE(48) } : null;
  }

  async clockNow(): Promise<number> {
    const acc = await this.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
    if (!acc) throw new Error("clock sysvar missing");
    return Number(acc.data.readBigInt64LE(32));
  }

  async modelRegistered(hash: Buffer): Promise<boolean> {
    return (await this.programAccount(this.modelPda(hash), DISC.model)) !== null;
  }

  async getBatch(id: number): Promise<BatchAccount | null> {
    const address = this.batchPda(id);
    const d = await this.programAccount(address, DISC.batch);
    return d ? decodeBatch(address, d) : null;
  }

  private async send(ix: TransactionInstruction): Promise<string> {
    if (!this.authority) throw new Error("read-only chain client");
    return sendAndConfirmTransaction(this.conn, new Transaction().add(ix), [this.authority], { commitment: "confirmed", maxRetries: 5 });
  }

  initLedger(): Promise<string> {
    return this.send(
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: this.authorityKey, isSigner: true, isWritable: true },
          { pubkey: this.ledger, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.from(DISC.initLedger),
      }),
    );
  }

  registerModel(hash: Buffer, label: string): Promise<string> {
    const l = Buffer.alloc(32);
    l.write(label.slice(0, 32), "utf8");
    return this.send(
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: this.authorityKey, isSigner: true, isWritable: true },
          { pubkey: this.ledger, isSigner: false, isWritable: true },
          { pubkey: this.modelPda(hash), isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([Buffer.from(DISC.registerModel), hash, l]),
      }),
    );
  }

  commitBatch(batchId: number, modelHash: Buffer, root: Buffer, count: number, windowStart: number, windowEnd: number): Promise<string> {
    return this.send(
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: this.authorityKey, isSigner: true, isWritable: true },
          { pubkey: this.ledger, isSigner: false, isWritable: true },
          { pubkey: this.modelPda(modelHash), isSigner: false, isWritable: false },
          { pubkey: this.batchPda(batchId), isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([Buffer.from(DISC.commitBatch), root, u32(count), i64(windowStart), i64(windowEnd)]),
      }),
    );
  }

  resolveBatch(batchId: number, horizon: number, outcomesRoot: Buffer, resolved: number, survived: number, brierE6: number): Promise<string> {
    return this.send(
      new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: this.authorityKey, isSigner: true, isWritable: false },
          { pubkey: this.ledger, isSigner: false, isWritable: false },
          { pubkey: this.batchPda(batchId), isSigner: false, isWritable: true },
        ],
        data: Buffer.concat([Buffer.from(DISC.resolveBatch), u16(horizon), outcomesRoot, u32(resolved), u32(survived), u32(brierE6)]),
      }),
    );
  }
}
