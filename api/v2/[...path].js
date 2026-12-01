const http = require("node:http");
const https = require("node:https");

module.exports = (req, res) => {
  const backend = process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
  let target;
  try {
    target = new URL(backend);
  } catch (_) {
    res.statusCode = 502;
    res.end("Invalid BACKEND_ORIGIN");
    return;
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    res.statusCode = 502;
    res.end("Invalid BACKEND_ORIGIN");
    return;
  }

  const transport = target.protocol === "https:" ? https : http;
  const proxy = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === "https:" ? 443 : 80),
    method: req.method,
    path: req.url,
    headers: Object.assign({}, req.headers, { host: target.host })
  }, (upstream) => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });

  proxy.on("error", () => {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end("Backend unavailable");
    } else {
      res.destroy();
    }
  });

  req.on("aborted", () => proxy.destroy());
  req.pipe(proxy);
};
