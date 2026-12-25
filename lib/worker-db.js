import pg from "pg";
import { buildMarketPageQuery, buildPriceQuery } from "./quotes-query.js";

function num(value) {
  return Number(value);
}

export async function withClient(connectionString, fn) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function pingDb(connectionString) {
  await withClient(connectionString, (client) => client.query("select 1"));
}

function assembleMarkets(markets, outcomes, prices) {
  const byId = new Map();
  for (const row of markets) {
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
  for (const row of outcomes) {
    const market = byId.get(row.market_id);
    if (!market) continue;
    const leg = [row.outcome_name, num(row.payout), {}];
    market.o.push(leg);
    legs.set(`${row.market_id}\0${row.outcome_name}`, leg);
  }

  for (const row of prices) {
    const leg = legs.get(`${row.market_id}\0${row.outcome_name}`);
    if (!leg) continue;
    const day = String(row.days_before);
    if (!leg[2][day]) leg[2][day] = [];
    leg[2][day].push([num(row.price), num(row.tick_ts)]);
  }

  return [...byId.values()];
}

export async function loadMarketsPage(connectionString, query) {
  const page = typeof query === "object" && query ? query : { offset: 0, limit: 40 };
  return withClient(connectionString, async (db) => {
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
    return assembleMarkets(markets.rows, outcomes.rows, prices.rows);
  });
}

export async function saveMarkets(connectionString, markets) {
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

  return withClient(connectionString, async (client) => {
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
      await client.query("rollback");
      throw error;
    }
  });
}
