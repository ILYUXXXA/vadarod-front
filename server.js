const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8124);
const BACKEND = process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};
const APP_FILES = new Set(["/index.html", "/agent.js", "/agent.css", "/form-fill.mjs", "/assets/vendor/marked.umd.js", "/assets/vendor/pdfjs/pdf.min.mjs", "/assets/vendor/pdfjs/pdf.worker.min.mjs"]);

function send(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(message);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/v2" || url.pathname.startsWith("/api/v2/")) {
    let target;
    try { target = new URL(BACKEND); } catch (_) { return send(res, 502, "Invalid BACKEND_ORIGIN"); }
    if (!["http:", "https:"].includes(target.protocol)) return send(res, 502, "Invalid BACKEND_ORIGIN");
    const transport = target.protocol === "https:" ? https : http;
    const proxy = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: url.pathname + url.search,
      headers: Object.assign({}, req.headers, { host: target.host })
    }, (upstream) => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.on("error", () => res.destroy());
      upstream.pipe(res);
    });
    proxy.on("error", () => { if (!res.headersSent) send(res, 502, "Backend unavailable"); else res.destroy(); });
    res.on("close", () => { if (!res.writableEnded) proxy.destroy(); });
    req.pipe(proxy);
    return;
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (_) { return send(res, 400, "Bad path"); }
  if (pathname === "/") pathname = "/index.html";
  const isAppFile = APP_FILES.has(pathname);
  const isPublicAsset = /^\/assets\/sber-original\/[\w.-]+$/.test(pathname);
  if (!isAppFile && !isPublicAsset) return send(res, 404, "Not found");
  const type = MIME[path.extname(pathname).toLowerCase()];
  if (!type) return send(res, 404, "Not found");
  if (!["GET", "HEAD"].includes(req.method)) return send(res, 405, "Method not allowed");
  fs.readFile(path.join(ROOT, pathname), (readError, body) => {
    if (readError) return send(res, 404, "Not found");
    res.writeHead(200, { "Content-Type": type, "Cache-Control": isAppFile ? "no-cache" : "public, max-age=300" });
    res.end(req.method === "HEAD" ? undefined : body);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write("Frontend: http://127.0.0.1:" + PORT + "\n");
  process.stdout.write("API proxy: " + BACKEND + "\n");
});
