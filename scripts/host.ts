import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// The hosted site: the static pages from site/, and the exported record under /data/ read from a data directory that
// the forge's agent refreshes after every hourly batch through the token-protected /_sync/ endpoints. The record is
// public; the token only decides who may replace it.

const siteDir = resolve(process.env.SITE_DIR ?? fileURLToPath(new URL("../site/", import.meta.url)));
const dataDir = resolve(process.env.DATA_DIR ?? "/data/public");
const token = process.env.ACTUARY_SYNC_TOKEN ?? "";
const port = Number(process.env.PORT ?? 8787);
const host = process.env.HOST ?? "0.0.0.0";
const MAX_FILE = 8 * 1024 * 1024;
const PATH_OK = /^(?:[a-z0-9_-]+\/){0,2}[a-z0-9_-][a-z0-9_.-]*\.json$/i;
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const compressible = new Set([".html", ".js", ".css", ".json", ".svg"]);
const gz = new Map<string, Buffer>();

mkdirSync(dataDir, { recursive: true });

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const safe = (root: string, rel: string) => {
  const file = resolve(root, "." + sep + rel);
  return file.startsWith(root + sep) ? file : null;
};
const authorised = (req: IncomingMessage) => {
  const given = Buffer.from(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const want = Buffer.from(token);
  return token.length >= 32 && given.length === want.length && timingSafeEqual(given, want);
};
const json = (res: ServerResponse, status: number, body: unknown) =>
  void res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(body));

function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name), prefix + e.name + "/") : e.name.endsWith(".json") ? [prefix + e.name] : [],
  );
}

async function body(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit) throw new RangeError("too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function sync(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (!token) return void res.writeHead(404).end("not found");
  if (!authorised(req)) {
    await new Promise((r) => setTimeout(r, 500));
    return json(res, 401, { error: "unauthorised" });
  }
  if (url.pathname === "/_sync/manifest" && req.method === "GET") {
    const files: Record<string, string> = {};
    for (const f of listFiles(dataDir)) files[f] = sha(await readFile(join(dataDir, f)));
    return json(res, 200, { files });
  }
  if (url.pathname === "/_sync/file" && req.method === "PUT") {
    const path = url.searchParams.get("path") ?? "";
    const file = PATH_OK.test(path) ? safe(dataDir, path) : null;
    if (!file) return json(res, 400, { error: "bad path" });
    let data: Buffer;
    try {
      data = await body(req, MAX_FILE);
    } catch {
      return json(res, 413, { error: "too large" });
    }
    mkdirSync(dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    writeFileSync(tmp, data);
    renameSync(tmp, file);
    gz.clear();
    return json(res, 200, { path, sha256: sha(data) });
  }
  if (url.pathname === "/_sync/prune" && req.method === "POST") {
    let keep: Set<string>;
    try {
      keep = new Set(JSON.parse((await body(req, 1024 * 1024)).toString()).keep);
    } catch {
      return json(res, 400, { error: "bad body" });
    }
    const removed = listFiles(dataDir).filter((f) => !keep.has(f));
    for (const f of removed) rmSync(join(dataDir, f));
    gz.clear();
    return json(res, 200, { removed: removed.length });
  }
  return json(res, 404, { error: "not found" });
}

async function serve(req: IncomingMessage, res: ServerResponse, url: URL) {
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return void res.writeHead(400).end("bad request");
  }
  if (path.endsWith("/")) path += "index.html";
  const file = path.startsWith("/data/") ? safe(dataDir, path.slice(6)) : safe(siteDir, path.slice(1));
  if (!file || /(^|[\\/])\./.test(path)) return void res.writeHead(404).end("not found");
  let data: Buffer;
  try {
    if (!statSync(file).isFile()) throw new Error();
    data = await readFile(file);
  } catch {
    return void res.writeHead(404).end("not found");
  }
  const ext = extname(file);
  const etag = '"' + sha(data).slice(0, 32) + '"';
  const headers: Record<string, string | number> = {
    "content-type": types[ext] ?? "application/octet-stream",
    "cache-control": "no-cache",
    etag,
    vary: "accept-encoding",
  };
  if (req.headers["if-none-match"] === etag) return void res.writeHead(304, headers).end();
  if (compressible.has(ext) && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && data.length > 1024) {
    let z = gz.get(file + etag);
    if (!z) gz.set(file + etag, (z = gzipSync(data)));
    return void res.writeHead(200, { ...headers, "content-encoding": "gzip", "content-length": z.length }).end(req.method === "HEAD" ? undefined : z);
  }
  res.writeHead(200, { ...headers, "content-length": data.length }).end(req.method === "HEAD" ? undefined : data);
}

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

async function handle(req: IncomingMessage, res: ServerResponse) {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://localhost");
  } catch {
    return void res.writeHead(400).end("bad request");
  }
  if (url.pathname === "/healthz") return void res.writeHead(200).end("ok");
  if (url.pathname.startsWith("/_sync/")) return sync(req, res, url);
  if (req.method === "GET" || req.method === "HEAD") return serve(req, res, url);
  res.writeHead(405).end();
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(JSON.stringify({ t: new Date().toISOString(), msg: "request failed", path: req.url?.slice(0, 200), error: String(e).slice(0, 300) }));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
}).listen(port, host, () => console.log(`The Actuary on http://${host}:${port}, data in ${dataDir}`));
