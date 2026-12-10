// Collects Rahvaalgatus data for the impact dashboard. Needs Node 18 or newer.
//   node fetch-data.js          normal run: only fetches feeds that may have changed
//   FULL=1 node fetch-data.js   re-fetch every initiative's feed
const fs = require("fs");
const B = "https://rahvaalgatus.ee";
const UA = "rahvaalgatus-impact-dashboard (open-data research project)";
const OUTCOME_PHASES = ["parliament", "government", "done"];

const json = (p, t) => fetch(B + p, {headers: {Accept: `application/vnd.rahvaalgatus.${t}+json; v=1`, "User-Agent": UA}})
  .then(r => { if (!r.ok) throw new Error(`${p} ${r.status}`); return r.json(); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- Atom feed parsing (no dependencies) ---------- */
const unesc = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
  .replace(/&apos;|&#39;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, "&");
const tag = (x, n) => { const m = x.match(new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`)); return m ? unesc(m[1]).trim() : null; };
const parseFeed = xml => [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/g)].map(m => ({
  title: tag(m[1], "title") || "", at: tag(m[1], "published"), text: (tag(m[1], "content") || "").replace(/<[^>]+>/g, "").trim()}));

/* The feed shows the parliament's decision as an Estonian sentence. Map it back to the platform's decision codes. */
const PDEC = [
  ["draft-act-or-national-matter", /algatada eelnõu/], ["forward-to-government", /Vabariigi Valitsusele/],
  ["forward", /pädevale institutsioonile/], ["reject", /tagasi lükata/],
  ["return", /tagastatud puuduste/], ["solve-differently", /muul viisil/]];

function summarise(init, entries) {
  const first = re => entries.find(e => re.test(e.title));
  const at = re => (first(re) || {}).at || null;
  const has = re => entries.some(e => re.test(e.title));
  const pf = first(/^Algatuse menetlus Riigikogus on lõppenud$/);
  const gf = first(/^Algatuse menetlus .+ lõpetatud$/);
  return {
    id: init.id, for: init.for, phase: init.phase,
    sentAt: at(/^Algatus saadeti (Riigikokku|menetlusse)$/),
    receivedAt: at(/^Algatus jõudis Riigikokku$/),
    acceptedAt: at(/^Algatus menetlusse võetud$/),
    parliamentFinishedAt: pf ? pf.at : null,
    parliamentDecision: pf ? ((PDEC.find(([, re]) => re.test(pf.text)) || [])[0] || null) : null,
    sentToGovernmentAt: at(/^Algatus edastati /),
    finishedGovernmentAt: gf ? gf.at : null,
    governmentDecision: gf ? (gf.text.replace(/^Otsus:\s*/, "") || null) : null,
    flags: {board: has(/juhatuse istung/), committee: has(/komisjon/i), plenary: has(/täiskogul/), nationalMatter: has(/riikliku küsimuse/)},
    t: entries.map(e => e.title)};
}

/* ---------- main ---------- */
async function main() {
  const now = new Date(), q0 = now.getUTCFullYear() * 4 + Math.floor(now.getUTCMonth() / 3);
  const quarterStarts = Array.from({length: 8}, (_, i) => { const t = q0 - 7 + i;
    return new Date(Date.UTC(Math.floor(t / 4), (t % 4) * 3, 1)).toISOString().slice(0, 10); });
  const [stats, initiatives, signaturesSince] = await Promise.all([
    json("/statistics", "statistics"), json("/initiatives?order=-signatureCount", "initiative"),
    Promise.all(quarterStarts.map(d => json("/initiatives?signedSince=" + d, "initiative")
      .then(l => l.reduce((a, x) => a + (x.signaturesSinceCount || 0), 0))))]);

  const file = "data/outcomes.json";
  const old = fs.existsSync(file) && !process.env.FULL ? JSON.parse(fs.readFileSync(file, "utf8")) : {items: []};
  const cache = new Map(old.items.map(o => [o.id, o]));
  const wanted = initiatives.filter(i => OUTCOME_PHASES.includes(i.phase));
  const todo = wanted.filter(i => { const c = cache.get(i.id); return !(c && c.phase === "done" && i.phase === "done"); });
  console.log(`${wanted.length} initiatives with outcomes, fetching ${todo.length} feeds`);

  let next = 0, failed = 0;
  await Promise.all(Array.from({length: 4}, async () => {
    while (next < todo.length) {
      const init = todo[next++];
      try {
        const r = await fetch(`${B}/initiatives/${init.id}`, {headers: {Accept: "application/atom+xml", "User-Agent": UA}});
        if (!r.ok) throw new Error("HTTP " + r.status);
        cache.set(init.id, summarise(init, parseFeed(await r.text())));
      } catch (e) { failed++; console.warn("feed failed:", init.id, e.message); }
      await sleep(200);
    }
  }));
  if (todo.length > 20 && failed > todo.length / 2) throw new Error("Too many feed failures; keeping the previous data.");

  const items = wanted.map(i => cache.get(i.id)).filter(Boolean);
  const day = now.toISOString().slice(0, 10);
  fs.mkdirSync("data/history", {recursive: true});
  fs.writeFileSync("data/latest.json", JSON.stringify({fetchedAt: now.toISOString(), stats, initiatives, quarterStarts, signaturesSince}));
  fs.writeFileSync(file, JSON.stringify({fetchedAt: now.toISOString(), items}));
  fs.writeFileSync(`data/history/${day}.json`, JSON.stringify({fetchedAt: now.toISOString(), stats}));
  console.log(`Done. ${items.length} outcome records, ${failed} failed feeds.`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = {parseFeed, summarise};
