const http = require("node:http");
const https = require("node:https");

module.exports = (req, res) => {
  const backend = process.env.BACKEND_ORIGIN || "https://vadarod-bank-api.onrender.com";
  let target;
  try {
    target = new URL(backend);
  } catch (_) {
    res.statusCode = 502;
    res.end(JSON.stringify({ error: "Invalid BACKEND_ORIGIN" }));
    return;
  }

  const transport = target.protocol === "https:" ? https : http;
  const path = req.url || "/";
  const proxy = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === "https:" ? 443 : 80),
    method: req.method,
    path,
    headers: Object.assign({}, req.headers, {
      host: target.host,
      "accept-encoding": "identity"
    })
  }, upstream => {
    res.statusCode = upstream.statusCode || 502;
    for (const [key, value] of Object.entries(upstream.headers)) {
      if (value !== undefined && !["connection", "transfer-encoding"].includes(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    }
    upstream.pipe(res);
  });

  proxy.on("error", err => {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error: "Backend proxy failed", detail: err.message }));
    } else res.destroy();
  });
  req.on("aborted", () => proxy.destroy());
  req.pipe(proxy);
};
