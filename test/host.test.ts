import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "actuary-host-test-"));
const TOKEN = "t".repeat(40);
const running: ChildProcess[] = [];
after(() => {
  for (const c of running) c.kill();
  rmSync(dir, { recursive: true, force: true });
});

async function start(env: Record<string, string> = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const data = join(dir, "served-" + port);
  const site = join(dir, "site");
  mkdirSync(site, { recursive: true });
  writeFileSync(join(site, "index.html"), "<h1>The Actuary</h1>");
  writeFileSync(join(dir, "secret.txt"), "outside");
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/host.ts"], {
    env: { PATH: process.env.PATH ?? "", PORT: String(port), HOST: "127.0.0.1", SITE_DIR: site, DATA_DIR: data, ACTUARY_SYNC_TOKEN: TOKEN, ...env },
    stdio: "ignore",
  });
  running.push(child);
  const url = "http://127.0.0.1:" + port;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url + "/healthz")).ok) return { url, data };
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("host did not start");
}
const auth = { authorization: "Bearer " + TOKEN };
const put = (url: string, path: string, body: string, headers: Record<string, string> = auth) => fetch(url + "/_sync/file?path=" + encodeURIComponent(path), { method: "PUT", body, headers });

describe("host", () => {
  it("serves the site and the record, and gzips large json", async () => {
    const { url } = await start();
    assert.equal(await fetch(url + "/").then((r) => r.text()), "<h1>The Actuary</h1>");
    assert.equal((await put(url, "batches/1.json", JSON.stringify({ a: "x".repeat(5000) }))).status, 200);
    const r = await fetch(url + "/data/batches/1.json", { headers: { "accept-encoding": "gzip" } });
    assert.equal(r.headers.get("content-encoding"), "gzip");
    assert.equal((await r.json()).a.length, 5000);
    const etag = r.headers.get("etag")!;
    assert.equal((await fetch(url + "/data/batches/1.json", { headers: { "if-none-match": etag } })).status, 304);
    assert.equal((await fetch(url + "/data/batches/missing.json")).status, 404);
  });

  it("answers a request target that is not a URL with 400 and keeps serving (A1)", async () => {
    const { url } = await start();
    const raw = (target: string) =>
      new Promise<string>((resolve) => {
        const sock = connect(Number(new URL(url).port), "127.0.0.1", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
        let out = "";
        sock.on("data", (d) => (out += d));
        sock.on("close", () => resolve(out.split("\r\n")[0] ?? ""));
        sock.on("error", () => resolve(""));
      });
    for (const target of ["//:99999/", "//%2f", "//[::1/x", "http://[::1/x", "/%", "/%E0%A4%A"]) assert.match(await raw(target), /HTTP\/1.1 (400|404)/, target);
    assert.equal((await fetch(url + "/healthz")).status, 200, "the host is still up");
  });

  it("sends a content security policy and nosniff on every answer (A3)", async () => {
    const { url } = await start();
    for (const path of ["/", "/healthz", "/data/none.json", "/_sync/manifest"]) {
      const r = await fetch(url + path);
      assert.match(r.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
      assert.equal(r.headers.get("x-content-type-options"), "nosniff", path);
    }
  });

  it("refuses sync without the right token, and has no sync at all without a token", async () => {
    const { url } = await start();
    for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: "Bearer " + "t".repeat(39) }]) {
      assert.equal((await put(url, "a.json", "{}", headers)).status, 401);
      assert.equal((await fetch(url + "/_sync/manifest", { headers })).status, 401);
    }
    const open = await start({ ACTUARY_SYNC_TOKEN: "" });
    assert.equal((await put(open.url, "a.json", "{}")).status, 404);
    const short = await start({ ACTUARY_SYNC_TOKEN: "short" });
    assert.equal((await put(short.url, "a.json", "{}", { authorization: "Bearer short" })).status, 401);
  });

  it("writes only json files inside the data directory", async () => {
    const { url, data } = await start();
    for (const path of ["../secret.txt", "../../etc/passwd", "a/../../b.json", "/abs.json", "a.txt", "a/b/c/d.json", ".hidden.json", "x.json/..", ""]) {
      assert.equal((await put(url, path, "{}")).status, 400, JSON.stringify(path));
    }
    assert.equal(readFileSync(join(dir, "secret.txt"), "utf8"), "outside");
    assert.equal((await fetch(url + "/data/..%2f..%2fsecret.txt")).status, 404);
    assert.equal((await fetch(url + "/..%2fsecret.txt")).status, 404);
    assert.equal((await put(url, "big.json", "x".repeat(9 * 1024 * 1024))).status, 413);
    assert.equal((await put(url, "ok.json", "{}")).status, 200);
    assert.equal(readFileSync(join(data, "ok.json"), "utf8"), "{}");
  });

  it("push-public uploads what differs, puts the ledger last and prunes what the export dropped", async () => {
    const { url } = await start();
    const out = join(dir, "export");
    mkdirSync(join(out, "batches"), { recursive: true });
    writeFileSync(join(out, "batches", "1.json"), '{"b":1}');
    writeFileSync(join(out, "batches", "2.json"), '{"b":2}');
    writeFileSync(join(out, "ledger.json"), '{"n":2}');
    writeFileSync(join(out, "summary.json"), "{}");
    await put(url, "batches/old.json", "{}");
    const run = () => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/push-public.ts", url], { env: { PATH: process.env.PATH ?? "", ACTUARY_SYNC_TOKEN: TOKEN, ACTUARY_DATA: out + "/" }, encoding: "utf8" });
    const first = run();
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(JSON.parse(first.stdout), { ...JSON.parse(first.stdout), files: 4, uploaded: 4, removed: 1 });
    assert.equal(await fetch(url + "/data/batches/old.json").then((r) => r.status), 404);
    assert.equal(await fetch(url + "/data/ledger.json").then((r) => r.text()), '{"n":2}');
    writeFileSync(join(out, "batches", "2.json"), '{"b":3}');
    const second = JSON.parse(run().stdout);
    assert.equal(second.uploaded, 1);
    assert.equal(second.removed, 0);
    assert.equal(await fetch(url + "/data/batches/2.json").then((r) => r.text()), '{"b":3}');
    const wrong = spawnSync(process.execPath, ["scripts/push-public.ts", url], { env: { PATH: process.env.PATH ?? "", ACTUARY_SYNC_TOKEN: "w".repeat(40) }, encoding: "utf8" });
    assert.notEqual(wrong.status, 0);
  });
});
