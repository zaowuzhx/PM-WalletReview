import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, loadMarketsPage, ping, saveMarkets, withDb } from "./db.js";
import { parseQuoteQuery } from "./lib/quotes-query.js";
import { createPgMonitorStore, monitorStoreError } from "./lib/monitor-pg-store.js";
import { createMonitorService } from "./lib/monitor-service.js";

loadEnv();

const monitor = createMonitorService(createPgMonitorStore(async (work) => {
  return withDb(async (pool) => {
    const client = await pool.connect();
    try {
      return await work(client);
    } finally {
      client.release();
    }
  });
}));

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "public");
const port = Number(process.env.PORT) || 3780;
const MAX_QUOTES_BYTES = 200 * 1024 * 1024;

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-cache",
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function handleHealth(req, res) {
  if (req.method !== "GET") {
    send(res, 405, "Method not allowed");
    return;
  }
  try {
    await ping();
    send(res, 200, JSON.stringify({ ok: true }), "application/json; charset=utf-8");
  } catch {
    send(res, 500, JSON.stringify({ ok: false }), "application/json; charset=utf-8");
  }
}

async function handleMonitor(req, res, url) {
  const sendJson = (status, data) => {
    send(res, status, JSON.stringify(data), "application/json; charset=utf-8");
  };
  try {
    if (url.pathname === "/api/monitor/tasks" && req.method === "GET") {
      sendJson(200, { tasks: await monitor.list() });
      return;
    }
    if (url.pathname === "/api/monitor/tasks" && req.method === "POST") {
      const raw = await readBody(req, 64 * 1024);
      sendJson(200, await monitor.create(JSON.parse(raw.toString("utf8"))));
      return;
    }
    if (url.pathname === "/api/monitor/settle" && req.method === "POST") {
      await monitor.settleAll();
      sendJson(200, { tasks: await monitor.list() });
      return;
    }
    const match = url.pathname.match(/^\/api\/monitor\/tasks\/([^/]+)(?:\/(run|settle|positions)(?:\/([^/]+))?)?$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      if (match[2] === "run" && req.method === "POST") {
        sendJson(200, await monitor.run(id));
        return;
      }
      if (match[2] === "settle" && req.method === "POST") {
        sendJson(200, { task: await monitor.settle(id) });
        return;
      }
      if (match[2] === "positions" && !match[3] && req.method === "POST") {
        const raw = await readBody(req, 64 * 1024);
        sendJson(200, { task: await monitor.addPosition(id, JSON.parse(raw.toString("utf8"))) });
        return;
      }
      if (match[2] === "positions" && match[3] && req.method === "DELETE") {
        sendJson(200, { task: await monitor.removePosition(id, decodeURIComponent(match[3])) });
        return;
      }
      if (!match[2] && req.method === "PUT") {
        const raw = await readBody(req, 64 * 1024);
        sendJson(200, { task: await monitor.update(id, JSON.parse(raw.toString("utf8"))) });
        return;
      }
      if (!match[2] && req.method === "DELETE") {
        await monitor.remove(id);
        sendJson(200, { ok: true });
        return;
      }
    }
    sendJson(404, { error: "Not found" });
  } catch (error) {
    const message = monitorStoreError(error);
    const status = message.includes("不存在") ? 404 : message.includes("还没建好") ? 500 : 400;
    sendJson(status, { error: message });
  }
}

async function handleQuotes(req, res, url) {
  try {
    if (req.method === "GET") {
      const query = parseQuoteQuery(url.searchParams);
      const markets = await loadMarketsPage(query);
      const last = markets[markets.length - 1];
      send(res, 200, JSON.stringify({
        markets,
        offset: query.offset,
        limit: query.limit,
        nextOffset: query.offset + markets.length,
        nextAfterTs: last ? last.t : null,
        nextAfterId: last ? last.id : null,
        done: markets.length < query.limit,
      }), "application/json; charset=utf-8");
      return;
    }
    if (req.method === "POST") {
      const raw = await readBody(req, MAX_QUOTES_BYTES);
      const data = JSON.parse(raw.toString("utf8"));
      if (!data || !Array.isArray(data.markets)) {
        send(res, 400, "Bad quotes");
        return;
      }
      const count = await saveMarkets(data.markets);
      send(res, 200, JSON.stringify({ ok: true, markets: count }), "application/json; charset=utf-8");
      return;
    }
    send(res, 405, "Method not allowed");
  } catch (error) {
    send(res, error.message === "too large" ? 413 : 500, "Database error");
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/api/quotes") {
    handleQuotes(req, res, url);
    return;
  }
  if (url.pathname === "/api/health") {
    handleHealth(req, res);
    return;
  }
  if (url.pathname.startsWith("/api/monitor/")) {
    handleMonitor(req, res, url);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    send(res, 405, "Method not allowed");
    return;
  }
  let raw = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (raw.endsWith("/")) raw += "index.html";
  const file = path.normalize(path.join(root, raw));
  if (!file.startsWith(root)) {
    send(res, 403, "Forbidden");
    return;
  }
  fs.readFile(file, (error, body) => {
    if (error) {
      send(res, error.code === "ENOENT" ? 404 : 500, error.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }
    res.writeHead(200, {
      "Content-Type": types[path.extname(file)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  });
});

server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;
server.requestTimeout = 0;

server.on("error", (error) => {
  console.error("server error", error.message);
});

process.on("uncaughtException", (error) => {
  console.error("uncaughtException", error && error.message ? error.message : error);
});

process.on("unhandledRejection", (error) => {
  console.error("unhandledRejection", error && error.message ? error.message : error);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Wallet Review: http://127.0.0.1:${port}`);
});

monitor.runDue().catch((error) => {
  console.error("monitor startup scan failed", error.message);
});
setInterval(() => {
  monitor.runDue().catch((error) => {
    console.error("monitor interval scan failed", error.message);
  });
}, monitor.intervalMs);
