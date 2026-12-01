const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { URL } = require("node:url");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8124);
const BACKEND = process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

function send(res, status, message) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(message);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/v2" || url.pathname.startsWith("/api/v2/")) {
    let target;
    try { target = new URL(BACKEND); } catch (_) { return send(res, 502, "Invalid BACKEND_ORIGIN"); }
    const proxy = http.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: url.pathname + url.search,
      headers: Object.assign({}, req.headers, { host: target.host })
    }, (upstream) => {
      res.writeHead(upstream.statusCode || 502, upstream.headers);
      upstream.pipe(res);
    });
    proxy.on("error", () => { if (!res.headersSent) send(res, 502, "Backend unavailable"); else res.destroy(); });
    req.pipe(proxy);
    return;
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch (_) { return send(res, 400, "Bad path"); }
  const candidate = path.resolve(ROOT, "." + pathname);
  if (candidate !== ROOT && !candidate.startsWith(ROOT + path.sep)) return send(res, 403, "Forbidden");
  fs.stat(candidate, (err, stat) => {
    const isAsset = !err && stat.isFile();
    const isSpaRoute = !err && stat.isDirectory()
      ? path.join(candidate, "index.html")
      : (!err ? null : path.join(ROOT, "index.html"));
    let file = isAsset ? candidate : isSpaRoute;
    if (!file) return send(res, 404, "Not found");
    fs.readFile(file, (readError, body) => {
      if (readError) return send(res, 404, "Not found");
      const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
      const isAppAsset = ["app.js", "app.css"].includes(path.basename(file));
      res.writeHead(200, { "Content-Type": type, "Cache-Control": path.basename(file) === "index.html" || isAppAsset ? "no-cache" : "public, max-age=300" });
      res.end(body);
    });
  });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write("Frontend: http://127.0.0.1:" + PORT + "\n");
  process.stdout.write("API proxy: " + BACKEND + "\n");
});
