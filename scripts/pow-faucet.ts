import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { availableParallelism } from "node:os";
import bs58 from "bs58";

const PROGRAM = new PublicKey("PoWSNH2hEZogtCg1Zgm51FnkmJperzYDgPK4fvs8taL");
const RPC = "https://api.devnet.solana.com";

function leadingA(pub: Uint8Array): number {
  const s = bs58.encode(pub);
  let n = 0;
  while (n < s.length && s[n] === "A") n++;
  return n;
}

if (!isMainThread) {
  const { difficulty } = workerData as { difficulty: number };
  for (;;) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "der" },
    });
    const pub = publicKey.subarray(publicKey.length - 32);
    if (leadingA(pub) >= difficulty) parentPort!.postMessage(Buffer.from(privateKey.subarray(privateKey.length - 32)));
  }
}

type Faucet = { spec: PublicKey; source: PublicKey; difficulty: number; amount: number; balance: number };

async function faucets(conn: Connection): Promise<Faucet[]> {
  const accs = await conn.getProgramAccounts(PROGRAM, { filters: [{ dataSize: 17 }] });
  const out: Faucet[] = [];
  for (const a of accs) {
    const d = a.account.data;
    const difficulty = d[8];
    const amount = Number(d.readBigUInt64LE(9));
    const [source] = PublicKey.findProgramAddressSync([Buffer.from("source"), a.pubkey.toBuffer()], PROGRAM);
    out.push({ spec: a.pubkey, source, difficulty, amount, balance: 0 });
  }
  const balances = await conn.getMultipleAccountsInfo(out.map((f) => f.source));
  balances.forEach((b, i) => (out[i].balance = b?.lamports ?? 0));
  return out.sort((a, b) => a.difficulty - b.difficulty || b.amount - a.amount);
}

async function main() {
  const [cmd = "list", keypairPath, targetSol = "3", maxDifficulty = "4"] = process.argv.slice(2);
  const conn = new Connection(RPC, "confirmed");
  const all = await faucets(conn);
  if (cmd === "list") {
    for (const f of all) console.log(f.difficulty, f.amount / 1e9, "SOL reward,", (f.balance / 1e9).toFixed(3), "SOL left", f.source.toBase58());
    return;
  }
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keypairPath, "utf8"))));
  const target = Number(targetSol) * 1e9;
  const usable = new Map<number, Faucet>();
  for (const f of all) {
    if (f.difficulty > Number(maxDifficulty) || f.balance < f.amount || f.amount > 50e9) continue;
    const cur = usable.get(f.difficulty);
    if (!cur || f.amount > cur.amount) usable.set(f.difficulty, f);
  }
  if (!usable.size) throw new Error("no usable faucet");
  const minDifficulty = Math.min(...usable.keys());
  console.log("usable faucets:", [...usable.values()].map((f) => `d${f.difficulty} ${f.amount / 1e9} SOL`).join(", "));
  const disc = createHash("sha256").update("global:airdrop").digest().subarray(0, 8);
  const start = await conn.getBalance(payer.publicKey);
  let pending = Promise.resolve();
  let done = false;
  const workers = Array.from({ length: Math.max(1, availableParallelism() - 2) }, () => new Worker(new URL(import.meta.url), { workerData: { difficulty: minDifficulty } }));
  await new Promise<void>((resolve) => {
    for (const w of workers)
      w.on("message", (seed: Buffer) => {
        if (done) return;
        pending = pending.then(async () => {
          if (done) return;
          const signer = Keypair.fromSeed(seed);
          const prefix = leadingA(signer.publicKey.toBytes());
          const choices = [...usable.values()].filter((f) => f.difficulty <= prefix).sort((a, b) => b.amount - a.amount);
          for (const f of choices) {
            const [receipt] = PublicKey.findProgramAddressSync([Buffer.from("receipt"), signer.publicKey.toBuffer(), Buffer.from([f.difficulty])], PROGRAM);
            const ix = new TransactionInstruction({
              programId: PROGRAM,
              keys: [
                { pubkey: payer.publicKey, isSigner: true, isWritable: true },
                { pubkey: signer.publicKey, isSigner: true, isWritable: false },
                { pubkey: receipt, isSigner: false, isWritable: true },
                { pubkey: f.spec, isSigner: false, isWritable: false },
                { pubkey: f.source, isSigner: false, isWritable: true },
                { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
              ],
              data: Buffer.from(disc),
            });
            try {
              const tx = new Transaction().add(ix);
              tx.feePayer = payer.publicKey;
              const sig = await conn.sendTransaction(tx, [payer, signer]);
              await conn.confirmTransaction(sig, "confirmed");
              console.log(`claimed ${f.amount / 1e9} SOL (d${f.difficulty}) with ${signer.publicKey.toBase58()}: ${sig}`);
            } catch (e) {
              console.log("claim failed:", e instanceof Error ? e.message.slice(0, 160) : e);
            }
          }
          const bal = await conn.getBalance(payer.publicKey);
          if (bal - start >= target) {
            done = true;
            console.log("balance", bal / 1e9, "SOL");
            resolve();
          }
        });
      });
  });
  await Promise.all(workers.map((w) => w.terminate()));
}

if (isMainThread) await main();
