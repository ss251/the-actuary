const KEY = process.env.COINGECKO_API_KEY;
const B = "https://pro-api.coingecko.com/api/v3";
async function g(p) {
  const r = await fetch(B + p, { headers: { "x-cg-pro-api-key": KEY } });
  const t = await r.text();
  try { return { s: r.status, j: JSON.parse(t) }; } catch { return { s: r.status, j: t.slice(0, 200) }; }
}
const now = Date.now() / 1000;
for (const page of process.argv.slice(2).map(Number)) {
  const r = await g("/onchain/networks/solana/new_pools?page=" + page);
  const d = Array.isArray(r.j?.data) ? r.j.data : [];
  const ages = d.map((x) => (now - Date.parse(x.attributes.pool_created_at) / 1000) / 3600);
  const tx = d.map((x) => { const t = x.attributes.transactions?.h1 || {}; return (t.buys || 0) + (t.sells || 0); });
  console.log(JSON.stringify({ page, status: r.s, n: d.length, ageH: ages.length ? [Math.min(...ages).toFixed(2), Math.max(...ages).toFixed(2)] : null, txh1: tx.join(","), err: d.length ? undefined : JSON.stringify(r.j).slice(0, 200) }));
}
const m = await g("/onchain/pools/megafilter?networks=solana&pool_created_hour_min=72&pool_created_hour_max=73&sort=pool_created_at_desc&page=1");
const md = Array.isArray(m.j?.data) ? m.j.data : [];
console.log(JSON.stringify({ megafilter: m.s, n: md.length, txh1: md.map((x) => { const t = x.attributes.transactions?.h1 || {}; return (t.buys || 0) + (t.sells || 0); }).join(","), tx24: md.map((x) => { const t = x.attributes.transactions?.h24 || {}; return (t.buys || 0) + (t.sells || 0); }).join(","), err: md.length ? undefined : JSON.stringify(m.j).slice(0, 300) }));
