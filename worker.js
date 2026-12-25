import { createMonitorService } from "./lib/monitor-service.js";
import { createPgMonitorStore, monitorStoreError } from "./lib/monitor-pg-store.js";
import { loadMarketsPage, pingDb, saveMarkets, withClient } from "./lib/worker-db.js";
import { parseQuoteQuery } from "./lib/quotes-query.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function createDbStore(env) {
  const connectionString = databaseUrl(env);
  if (!connectionString) throw new Error("数据库未配置");
  return createPgMonitorStore((work) => withClient(connectionString, work));
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new Error("请求内容不是有效 JSON");
  }
}

function databaseUrl(env) {
  return env.HYPERDRIVE?.connectionString || env.DATABASE_URL || "";
}

async function handleQuotes(request, env) {
  const connectionString = databaseUrl(env);
  if (!connectionString) return json({ error: "数据库未配置" }, 500);
  try {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const query = parseQuoteQuery(url.searchParams);
      const markets = await loadMarketsPage(connectionString, query);
      const last = markets[markets.length - 1];
      return json({
        markets,
        offset: query.offset,
        limit: query.limit,
        nextOffset: query.offset + markets.length,
        nextAfterTs: last ? last.t : null,
        nextAfterId: last ? last.id : null,
        done: markets.length < query.limit,
      });
    }
    if (request.method === "POST") {
      const data = await request.json();
      if (!data || !Array.isArray(data.markets)) return json({ error: "Bad quotes" }, 400);
      const count = await saveMarkets(connectionString, data.markets);
      return json({ ok: true, markets: count });
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (error) {
    console.error(JSON.stringify({
      message: "quotes failed",
      error: error instanceof Error ? error.message : "database error",
    }));
    return json({ error: "Database error" }, 500);
  }
}

async function handleHealth(request, env) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const connectionString = databaseUrl(env);
  if (!connectionString) return json({ ok: false }, 500);
  try {
    await pingDb(connectionString);
    return json({ ok: true });
  } catch (error) {
    console.error(JSON.stringify({
      message: "health check failed",
      error: error instanceof Error ? error.message : "database error",
    }));
    return json({ ok: false }, 500);
  }
}

async function handleMonitor(request, env) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    const service = createMonitorService(createDbStore(env));
    if (url.pathname === "/api/monitor/tasks" && request.method === "GET") {
      return json({ tasks: await service.list() });
    }
    if (url.pathname === "/api/monitor/tasks" && request.method === "POST") {
      return json(await service.create(await readJson(request)));
    }
    if (url.pathname === "/api/monitor/settle" && request.method === "POST") {
      await service.settleAll();
      return json({ tasks: await service.list() });
    }
    if (parts[0] === "api" && parts[1] === "monitor" && parts[2] === "tasks" && parts[3]) {
      const id = parts[3];
      if (parts[4] === "run" && request.method === "POST") {
        return json(await service.run(id));
      }
      if (parts[4] === "settle" && request.method === "POST") {
        return json({ task: await service.settle(id) });
      }
      if (parts[4] === "positions" && !parts[5] && request.method === "POST") {
        return json({ task: await service.addPosition(id, await readJson(request)) });
      }
      if (parts[4] === "positions" && parts[5] && request.method === "DELETE") {
        return json({ task: await service.removePosition(id, parts[5]) });
      }
      if (!parts[4] && request.method === "PUT") {
        return json({ task: await service.update(id, await readJson(request)) });
      }
      if (!parts[4] && request.method === "DELETE") {
        await service.remove(id);
        return json({ ok: true });
      }
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    const message = monitorStoreError(error);
    const status = message.includes("不存在") ? 404 : message.includes("还没建好") || message.includes("未配置") ? 500 : 400;
    return json({ error: message }, status);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/monitor/")) {
      return handleMonitor(request, env);
    }
    if (url.pathname === "/api/quotes") {
      return handleQuotes(request, env);
    }
    if (url.pathname === "/api/health") {
      return handleHealth(request, env);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },

  async scheduled(_controller, env, ctx) {
    const service = createMonitorService(createDbStore(env));
    ctx.waitUntil(
      service.runDue().then((done) => {
        console.log(JSON.stringify({ message: "monitor cron finished", tasks: done.length }));
      }).catch((error) => {
        console.error(JSON.stringify({
          message: "monitor cron failed",
          error: monitorStoreError(error),
        }));
      })
    );
  },
};
