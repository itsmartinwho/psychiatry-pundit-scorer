// Local receiver for social posts read in the owner's logged-in browser session (X search pages, LinkedIn activity
// pages). The page collects the posts it shows and submits them here; this script unions them by id into
// data/raw/social/<forecaster>/<channel>.json, the same store fetch-x.ts writes. No cookie or credential crosses.
// Use it sparingly: a logged-in account that pages fast gets rate-limited or flagged. docs/ROUNDS.md has the pace.
//   tsx scripts/social-receiver.ts            listens on http://127.0.0.1:8788
//   POST /save   JSON body, or a form with one field `payload` holding the JSON (for pages whose content policy
//                blocks fetch to localhost): { forecaster, channel, handle, docs: [{ id, url, date, text, reply? }] }
//   GET  /recv#<url-encoded JSON>   for pages that block both (X): set location.href to this and the page saves it
import http from "node:http";
import fs from "node:fs";
import { rel, writeJson, appendAudit, forecasterSlugs, socialDocs, socialPath, type SocialDoc } from "./pipeline/common";

const PORT = 8788;
http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  // X forbids both fetch and form posts to other origins, so the page hands its posts over by navigating the tab
  // to /recv with the JSON in the URL fragment (which never leaves the browser); this page posts it to /save.
  if (req.method === "GET" && req.url?.startsWith("/recv")) {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><body>sending<script>fetch("/save",{method:"POST",headers:{"content-type":"application/json"},body:decodeURIComponent(location.hash.slice(1))}).then(r=>r.text()).then(t=>{document.body.textContent=t;history.replaceState(null,"","/recv")})</script>`);
    return;
  }
  if (req.method !== "POST" || !req.url?.startsWith("/save")) { res.writeHead(404); res.end(); return; }
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 20_000_000) req.destroy(); });
  req.on("end", () => {
    try {
      const p = JSON.parse((req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded") ? new URLSearchParams(body).get("payload") ?? "" : body) as { forecaster: string; channel: string; handle?: string; docs: SocialDoc[] };
      if (!forecasterSlugs().includes(p.forecaster) || !/^[a-z]+$/.test(p.channel) || !Array.isArray(p.docs)) throw new Error("need forecaster, channel and docs");
      const byId = new Map<string, SocialDoc>(socialDocs(p.forecaster, p.channel).map((d) => [d.id, d]));
      const before = byId.size;
      let kept = 0;
      for (const d of p.docs) {
        if (!/^\d+$/.test(String(d.id)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date)) || !String(d.text ?? "").trim()) continue;
        // only the forecaster's own posts: the status URL must sit under the handle
        if (p.handle && !new RegExp(`/${p.handle}/status/`, "i").test(String(d.url))) continue;
        kept++;
        if (!byId.has(String(d.id))) byId.set(String(d.id), { id: String(d.id), url: String(d.url), date: d.date, title: "", text: String(d.text), reply: Boolean(d.reply) });
      }
      const docs = [...byId.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
      fs.mkdirSync(rel(`data/raw/social/${p.forecaster}`), { recursive: true });
      writeJson(rel(socialPath(p.forecaster, p.channel)), docs);
      appendAudit({ script: "social-receiver", forecaster: p.forecaster, channel: p.channel, received: p.docs.length, own_posts: kept, added: docs.length - before, total: docs.length, from: docs[0]?.date ?? null, to: docs[docs.length - 1]?.date ?? null });
      const out = { ok: true, received: p.docs.length, own_posts: kept, added: docs.length - before, total: docs.length };
      console.error(JSON.stringify(out));
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: false, error: (e as Error).message }));
    }
  });
}).listen(PORT, "127.0.0.1", () => console.error(`social-receiver listening on http://127.0.0.1:${PORT}`));
