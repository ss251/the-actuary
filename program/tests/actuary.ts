import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { assert } from "chai";
import { createHash } from "crypto";
import { Actuary } from "../target/types/actuary";

const { PublicKey, Keypair, SystemProgram, LAMPORTS_PER_SOL } = anchor.web3;

describe("actuary", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.actuary as Program<Actuary>;
  const authority = provider.wallet.publicKey;

  const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, program.programId)[0];
  const ledger = pda(Buffer.from("ledger"), authority.toBuffer());
  const modelHash = [...createHash("sha256").update("test model").digest()];
  const model = pda(Buffer.from("model"), ledger.toBuffer(), Buffer.from(modelHash));
  const label = [...Buffer.alloc(32, 0)].map((_, i) => "v0-test".charCodeAt(i) || 0);
  const batchPda = (id: number) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(id));
    return pda(Buffer.from("batch"), ledger.toBuffer(), b);
  };
  const root = (s: string) => [...createHash("sha256").update(s).digest()];
  const now = () => Math.floor(Date.now() / 1000);

  const expectError = async (p: Promise<unknown>, code: string) => {
    try {
      await p;
    } catch (e: any) {
      const text = String(e?.error?.errorCode?.code ?? e?.message ?? e);
      assert.include(text, code);
      return;
    }
    assert.fail(`expected ${code}`);
  };

  it("initialises the ledger and registers a model", async () => {
    await program.methods.initLedger().accountsPartial({ authority, ledger }).rpc();
    await program.methods.registerModel(modelHash, label).accountsPartial({ authority, ledger, model }).rpc();
    const l = await program.account.ledger.fetch(ledger);
    assert.equal(l.modelCount, 1);
    const m = await program.account.model.fetch(model);
    assert.deepEqual([...m.modelHash], modelHash);
    assert.equal(m.version, 0);
  });

  it("commits a batch whose window has closed and stamps the time", async () => {
    const before = now();
    await program.methods
      .commitBatch(root("batch 0"), 120, new anchor.BN(before - 3600), new anchor.BN(before - 60))
      .accountsPartial({ authority, ledger, model, batch: batchPda(0) })
      .rpc();
    const b = await program.account.batch.fetch(batchPda(0));
    assert.equal(b.batchId.toNumber(), 0);
    assert.equal(b.count, 120);
    assert.deepEqual([...b.root], root("batch 0"));
    assert.deepEqual([...b.modelHash], modelHash);
    assert.isAtLeast(b.committedAt.toNumber(), before - 120);
    const l = await program.account.ledger.fetch(ledger);
    assert.equal(l.batchCount.toNumber(), 1);
  });

  it("refuses a window that ends in the future or an empty batch", async () => {
    await expectError(
      program.methods.commitBatch(root("x"), 5, new anchor.BN(now()), new anchor.BN(now() + 3600)).accountsPartial({ authority, ledger, model, batch: batchPda(1) }).rpc(),
      "BadWindow",
    );
    await expectError(
      program.methods.commitBatch(root("x"), 0, new anchor.BN(now() - 10), new anchor.BN(now() - 5)).accountsPartial({ authority, ledger, model, batch: batchPda(1) }).rpc(),
      "EmptyBatch",
    );
  });

  it("refuses to resolve before the horizon has passed", async () => {
    await expectError(
      program.methods.resolveBatch(24, root("outcomes"), 120, 5, 40000).accountsPartial({ authority, ledger, batch: batchPda(0) }).rpc(),
      "TooEarly",
    );
  });

  it("resolves an old batch once per horizon", async () => {
    const t = now();
    await program.methods
      .commitBatch(root("batch 1"), 10, new anchor.BN(t - 80 * 3600), new anchor.BN(t - 73 * 3600))
      .accountsPartial({ authority, ledger, model, batch: batchPda(1) })
      .rpc();
    await program.methods.resolveBatch(24, root("o24"), 10, 2, 123456).accountsPartial({ authority, ledger, batch: batchPda(1) }).rpc();
    await program.methods.resolveBatch(72, root("o72"), 10, 1, 65432).accountsPartial({ authority, ledger, batch: batchPda(1) }).rpc();
    const b = await program.account.batch.fetch(batchPda(1));
    assert.equal(b.resolutions[0].survived, 2);
    assert.equal(b.resolutions[1].brierE6, 65432);
    assert.isAbove(b.resolutions[1].resolvedAt.toNumber(), 0);
    await expectError(
      program.methods.resolveBatch(24, root("again"), 10, 3, 1).accountsPartial({ authority, ledger, batch: batchPda(1) }).rpc(),
      "AlreadyResolved",
    );
    await expectError(
      program.methods.resolveBatch(48, root("o48"), 10, 1, 1).accountsPartial({ authority, ledger, batch: batchPda(1) }).rpc(),
      "BadHorizon",
    );
    await expectError(
      program.methods.resolveBatch(72, root("bad"), 11, 1, 1).accountsPartial({ authority, ledger, batch: batchPda(0) }).rpc(),
      "TooEarly",
    );
  });

  it("refuses commits from another wallet", async () => {
    const stranger = Keypair.generate();
    const sig = await provider.connection.requestAirdrop(stranger.publicKey, LAMPORTS_PER_SOL);
    await provider.connection.confirmTransaction(sig, "confirmed");
    const strangerLedger = pda(Buffer.from("ledger"), stranger.publicKey.toBuffer());
    let failed = false;
    try {
      await program.methods
        .commitBatch(root("forged"), 1, new anchor.BN(now() - 10), new anchor.BN(now() - 5))
        .accountsPartial({ authority: stranger.publicKey, ledger, model, batch: batchPda(2), systemProgram: SystemProgram.programId })
        .signers([stranger])
        .rpc();
    } catch {
      failed = true;
    }
    assert.isTrue(failed, "a stranger must not commit into this ledger");
    assert.notEqual(strangerLedger.toBase58(), ledger.toBase58());
  });
});
