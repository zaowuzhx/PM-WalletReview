import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { buildMarketPageQuery, buildPriceQuery } from "./lib/quotes-query.js";

const root = path.dirname(fileURLToPath(import.meta.url));

export function loadEnv() {
  const file = path.join(root, ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const i = trimmed.indexOf("=");
    if (i < 0) continue;
    const key = trimmed.slice(0, i);
    if (!(key in process.env)) process.env[key] = trimmed.slice(i + 1);
  }
}

let pool;

export function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT) || 5432,
      user: process.env.PGUSER,
      password: process.env.PGPASSWORD,
      database: process.env.PGDATABASE,
      ssl: { rejectUnauthorized: false },
      max: 8,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000,
    });
    pool.on("error", (error) => {
      console.error("database pool error", error.message);
    });
  }
  return pool;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isConnError(error) {
  const text = String((error && error.message) || error || "");
  return /terminated|ECONNRESET|ECONNREFUSED|ETIMEDOUT|timeout|Connection|not queryable|Client has encountered|server closed the connection/i.test(text);
}

async function resetPool() {
  const old = pool;
  pool = null;
  if (!old) return;
  try {
    await old.end();
  } catch {
    // The broken pool can be dropped even if close fails.
  }
}

export async function withDb(work, attempts = 4) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work(getPool());
    } catch (error) {
      last = error;
      if (!isConnError(error) || attempt === attempts - 1) throw error;
      console.error("database reconnect", error.message);
      await resetPool();
      await sleep(400 * (attempt + 1));
    }
  }
  throw last;
}

function num(value) {
  return Number(value);
}

export async function ping() {
  await withDb((db) => db.query("select 1"));
}

export async function loadMarkets() {
  const [markets, outcomes, prices] = await withDb((db) => Promise.all([
    db.query(`
      select id, question, url, event_title, category, volume, closed_ts, fee_rate
      from pm_wallet_review_market
      order by closed_ts, id
    `),
    db.query(`
      select market_id, outcome_name, payout
      from pm_wallet_review_outcome
      order by market_id, outcome_name
    `),
    db.query(`
      select market_id, outcome_name, days_before, tick_ts, price
      from pm_wallet_review_price
      order by market_id, outcome_name, days_before, tick_ts
    `),
  ]));

  const byId = new Map();
  for (const row of markets.rows) {
    byId.set(row.id, {
      id: row.id,
      q: row.question,
      u: row.url,
      e: row.event_title,
      c: row.category,
      v: num(row.volume),
      t: num(row.closed_ts),
      f: num(row.fee_rate),
      o: [],
    });
  }

  const legs = new Map();
  for (const row of outcomes.rows) {
    const market = byId.get(row.market_id);
    if (!market) continue;
    const leg = [row.outcome_name, num(row.payout), {}];
    market.o.push(leg);
    legs.set(`${row.market_id}\0${row.outcome_name}`, leg);
  }

  for (const row of prices.rows) {
    const leg = legs.get(`${row.market_id}\0${row.outcome_name}`);
    if (!leg) continue;
    const day = String(row.days_before);
    if (!leg[2][day]) leg[2][day] = [];
    leg[2][day].push([num(row.price), num(row.tick_ts)]);
  }

  return [...byId.values()];
}

export async function loadMarketsPage(query) {
  const page = typeof query === "object" && query ? query : { offset: 0, limit: 40 };
  return withDb(async (db) => {
  const marketQuery = buildMarketPageQuery({
    offset: page.offset || 0,
    limit: page.limit || 40,
    fromTs: page.fromTs,
    toTs: page.toTs,
    categories: page.categories,
    minVolume: page.minVolume,
    afterTs: page.afterTs,
    afterId: page.afterId,
  });
  const markets = await db.query(marketQuery.sql, marketQuery.params);
  const ids = markets.rows.map((row) => row.id);
  if (!ids.length) return [];
  const outcomes = await db.query(
    `
      select market_id, outcome_name, payout
      from pm_wallet_review_outcome
      where market_id = any($1::text[])
      order by market_id, outcome_name
    `,
    [ids]
  );
  const priceQuery = buildPriceQuery(ids, page.days);
  const prices = await db.query(priceQuery.sql, priceQuery.params);

  const byId = new Map();
  for (const row of markets.rows) {
    byId.set(row.id, {
      id: row.id,
      q: row.question,
      u: row.url,
      e: row.event_title,
      c: row.category,
      v: num(row.volume),
      t: num(row.closed_ts),
      f: num(row.fee_rate),
      o: [],
    });
  }

  const legs = new Map();
  for (const row of outcomes.rows) {
    const market = byId.get(row.market_id);
    if (!market) continue;
    const leg = [row.outcome_name, num(row.payout), {}];
    market.o.push(leg);
    legs.set(`${row.market_id}\0${row.outcome_name}`, leg);
  }

  for (const row of prices.rows) {
    const leg = legs.get(`${row.market_id}\0${row.outcome_name}`);
    if (!leg) continue;
    const day = String(row.days_before);
    if (!leg[2][day]) leg[2][day] = [];
    leg[2][day].push([num(row.price), num(row.tick_ts)]);
  }

  return [...byId.values()];
  });
}

export async function saveMarkets(markets) {
  if (!Array.isArray(markets) || !markets.length) return 0;
  const ids = [];
  const questions = [];
  const urls = [];
  const titles = [];
  const categories = [];
  const volumes = [];
  const closed = [];
  const fees = [];
  const outcomeIds = [];
  const outcomeNames = [];
  const payouts = [];
  const priceIds = [];
  const priceNames = [];
  const priceDays = [];
  const priceTicks = [];
  const priceValues = [];

  for (const market of markets) {
    const id = String(market.id || "");
    if (!id) continue;
    ids.push(id);
    questions.push(market.q || "");
    urls.push(market.u || "");
    titles.push(market.e || "");
    categories.push(market.c || "");
    volumes.push(Number(market.v) || 0);
    closed.push(Number(market.t) || 0);
    fees.push(Number(market.f) || 0);
    for (const leg of market.o || []) {
      const name = String(leg[0] || "");
      if (!name) continue;
      outcomeIds.push(id);
      outcomeNames.push(name);
      payouts.push(Number(leg[1]) || 0);
      const series = leg[2] || {};
      for (const [day, points] of Object.entries(series)) {
        const daysBefore = Number(day);
        if (!Number.isInteger(daysBefore) || daysBefore < 1 || daysBefore > 14) continue;
        for (const point of points || []) {
          priceIds.push(id);
          priceNames.push(name);
          priceDays.push(daysBefore);
          priceTicks.push(Number(point[1]) || 0);
          priceValues.push(Number(point[0]) || 0);
        }
      }
    }
  }
  if (!ids.length) return 0;

  return withDb(async () => {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query(
      `
        insert into pm_wallet_review_market
          (id, question, url, event_title, category, volume, closed_ts, fee_rate, updated_at)
        select id, question, url, event_title, category, volume, closed_ts, fee_rate, now()
        from unnest(
          $1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
          $6::numeric[], $7::bigint[], $8::numeric[]
        ) as t(id, question, url, event_title, category, volume, closed_ts, fee_rate)
        on conflict (id) do update set
          question = excluded.question,
          url = excluded.url,
          event_title = excluded.event_title,
          category = excluded.category,
          volume = excluded.volume,
          closed_ts = excluded.closed_ts,
          fee_rate = excluded.fee_rate,
          updated_at = now()
      `,
      [ids, questions, urls, titles, categories, volumes, closed, fees]
    );
    await client.query("delete from pm_wallet_review_price where market_id = any($1::text[])", [ids]);
    await client.query("delete from pm_wallet_review_outcome where market_id = any($1::text[])", [ids]);
    if (outcomeIds.length) {
      await client.query(
        `
          insert into pm_wallet_review_outcome (market_id, outcome_name, payout)
          select * from unnest($1::text[], $2::text[], $3::numeric[])
        `,
        [outcomeIds, outcomeNames, payouts]
      );
    }
    if (priceIds.length) {
      await client.query(
        `
          insert into pm_wallet_review_price
            (market_id, outcome_name, days_before, tick_ts, price)
          select * from unnest($1::text[], $2::text[], $3::smallint[], $4::bigint[], $5::numeric[])
          on conflict do nothing
        `,
        [priceIds, priceNames, priceDays, priceTicks, priceValues]
      );
    }
    await client.query("commit");
    return ids.length;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      // The connection may already be gone.
    }
    throw error;
  } finally {
    client.release();
  }
  });
}
