export const POLITICS = ["elections", "tweets_mentions", "geopolitics", "other", "recurring"];
export const KNOWN_CATEGORIES = new Set([...POLITICS, "art", "weather", "pop_culture"]);

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayStartTs(iso) {
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000);
}

export function parseQuoteQuery(searchParams) {
  const offset = Math.max(0, Math.floor(Number(searchParams.get("offset")) || 0));
  const from = String(searchParams.get("from") || "");
  const to = String(searchParams.get("to") || "");
  const category = String(searchParams.get("category") || "");
  const minVolume = Number(searchParams.get("minVolume"));
  const afterTs = Number(searchParams.get("afterTs"));
  const afterId = String(searchParams.get("afterId") || "");
  const days = [...new Set(
    String(searchParams.get("days") || "")
      .split(",")
      .map((value) => Number(value))
      .filter((day) => Number.isInteger(day) && day >= 1 && day <= 14)
  )].sort((a, b) => a - b);
  const filtered = DAY_RE.test(from) || DAY_RE.test(to) || category === "all" || KNOWN_CATEGORIES.has(category) || (Number.isFinite(minVolume) && minVolume > 0) || days.length > 0;
  const maxLimit = filtered ? 200 : 40;
  const limit = Math.min(maxLimit, Math.max(1, Math.floor(Number(searchParams.get("limit")) || maxLimit)));

  const query = { offset, limit };
  if (DAY_RE.test(from)) query.fromTs = dayStartTs(from);
  if (DAY_RE.test(to)) query.toTs = dayStartTs(to) + 86400 - 1;
  if (category === "all") query.categories = POLITICS.slice();
  else if (KNOWN_CATEGORIES.has(category)) query.categories = [category];
  if (Number.isFinite(minVolume) && minVolume > 0) query.minVolume = minVolume;
  if (days.length) query.days = days;
  if (Number.isFinite(afterTs) && afterId) {
    query.afterTs = afterTs;
    query.afterId = afterId;
  }
  return query;
}

export function buildMarketPageQuery(query) {
  const clauses = [];
  const params = [];
  const push = (value) => {
    params.push(value);
    return `$${params.length}`;
  };
  if (query.fromTs != null) clauses.push(`closed_ts >= ${push(query.fromTs)}`);
  if (query.toTs != null) clauses.push(`closed_ts <= ${push(query.toTs)}`);
  if (query.categories && query.categories.length) {
    clauses.push(`category = any(${push(query.categories)}::text[])`);
  }
  if (query.minVolume != null) clauses.push(`volume >= ${push(query.minVolume)}`);
  if (query.afterTs != null && query.afterId) {
    const tsPh = push(query.afterTs);
    const idPh = push(query.afterId);
    clauses.push(`(closed_ts > ${tsPh} or (closed_ts = ${tsPh} and id > ${idPh}))`);
  }
  const limitPh = push(query.limit);
  const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
  const offsetSql = query.afterTs != null && query.afterId ? "" : ` offset ${push(query.offset)}`;
  return {
    sql: `
      select id, question, url, event_title, category, volume, closed_ts, fee_rate
      from pm_wallet_review_market
      ${where}
      order by closed_ts, id
      limit ${limitPh}${offsetSql}
    `,
    params,
  };
}

export function buildPriceQuery(ids, days) {
  if (days && days.length) {
    return {
      sql: `
        select market_id, outcome_name, days_before, tick_ts, price
        from pm_wallet_review_price
        where market_id = any($1::text[])
          and days_before = any($2::smallint[])
        order by market_id, outcome_name, days_before, tick_ts
      `,
      params: [ids, days],
    };
  }
  return {
    sql: `
      select market_id, outcome_name, days_before, tick_ts, price
      from pm_wallet_review_price
      where market_id = any($1::text[])
      order by market_id, outcome_name, days_before, tick_ts
    `,
    params: [ids],
  };
}
