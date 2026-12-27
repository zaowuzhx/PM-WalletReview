const GAMMA_MARKET = "https://gamma-api.polymarket.com/markets";
const UNSETTLED_STATUS = new Set(["proposed", "disputed", "reproposed", "pending", "challenged"]);
const MAX_SETTLE = 40;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseDt(value) {
  if (!value) return null;
  let text = String(value).trim().replace(" ", "T");
  if (text.endsWith("+00")) text += ":00";
  if (text.endsWith("Z")) text = text.slice(0, -1) + "+00:00";
  const t = Date.parse(text);
  return Number.isFinite(t) ? t : null;
}

function asJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function money(value) {
  return Math.round(Number(value) * 100) / 100;
}

function sharesOf(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

export function positionKey(marketId, outcome) {
  return `${marketId}\0${outcome}`;
}

export function normalizePositionInput(input) {
  const marketId = String(input?.marketId || "").trim();
  const outcome = String(input?.outcome || "").trim();
  const amount = Number(input?.amount);
  const entryPrice = Number(input?.entryPrice);
  if (!marketId) throw new Error("缺少市场");
  if (!outcome) throw new Error("请选择代币");
  if (!(amount > 0)) throw new Error("加仓金额要大于 0");
  if (!(entryPrice > 0) || !(entryPrice < 1)) throw new Error("买入价格要大于 0 且小于 1");
  return {
    marketId,
    outcome,
    amount: money(amount),
    entryPrice,
    question: String(input?.question || "").trim(),
    eventTitle: String(input?.eventTitle || "").trim(),
    url: String(input?.url || "").trim(),
    tokenId: String(input?.tokenId || "").trim(),
  };
}

export function mergePosition(existing, input, now = Date.now()) {
  const fields = normalizePositionInput(input);
  const addedShares = fields.amount / fields.entryPrice;
  if (!existing) {
    return {
      id: crypto.randomUUID(),
      marketId: fields.marketId,
      outcome: fields.outcome,
      question: fields.question,
      eventTitle: fields.eventTitle,
      url: fields.url,
      tokenId: fields.tokenId,
      amount: fields.amount,
      shares: sharesOf(addedShares),
      entryPrice: fields.entryPrice,
      addedAt: now,
      updatedAt: now,
      status: "open",
      payoutPrice: null,
      proceeds: null,
      pnl: null,
      settledAt: null,
      winner: "",
    };
  }
  if (existing.status === "settled") throw new Error("这个代币已经结算，不能再加仓");
  const amount = money(existing.amount + fields.amount);
  const shares = sharesOf(existing.shares + addedShares);
  return {
    ...existing,
    question: fields.question || existing.question,
    eventTitle: fields.eventTitle || existing.eventTitle,
    url: fields.url || existing.url,
    tokenId: fields.tokenId || existing.tokenId,
    amount,
    shares,
    entryPrice: shares > 0 ? amount / shares : fields.entryPrice,
    updatedAt: now,
  };
}

export function settlementOf(market) {
  if (!market) return { settled: false, settledAt: null };
  const status = String(market.umaResolutionStatus || market.resolutionStatus || "").toLowerCase();
  const settledAt = parseDt(market.closedTime) || parseDt(market.umaEndDate) || parseDt(market.endDate);
  if (status === "resolved") return { settled: true, settledAt };
  if (UNSETTLED_STATUS.has(status)) return { settled: false, settledAt: null };
  if (market.closed === true && parseDt(market.closedTime)) {
    return { settled: true, settledAt: parseDt(market.closedTime) };
  }
  return { settled: false, settledAt: null };
}

export function payoutForOutcome(market, outcome) {
  const settlement = settlementOf(market);
  if (!settlement.settled) return null;
  const names = asJson(market.outcomes, []).map((item) => String(item));
  const prices = asJson(market.outcomePrices, []).map(Number);
  if (!names.length || names.length !== prices.length) return null;
  if (prices.every((price) => price === 0)) return null;
  const max = Math.max(...prices);
  const split = prices.every((price) => Math.abs(price - 0.5) < 0.02);
  if (!(max >= 0.99) && !split) return null;
  const index = names.findIndex((name) => name === outcome);
  if (index < 0 || !Number.isFinite(prices[index])) return null;
  let winner = "";
  if (max >= 0.99) winner = names[prices.indexOf(max)] || "";
  return {
    payoutPrice: prices[index],
    winner,
    settledAt: settlement.settledAt,
  };
}

export function settlePosition(position, market) {
  if (!position || position.status === "settled") return position;
  const payout = payoutForOutcome(market, position.outcome);
  if (!payout) return position;
  const proceeds = money(position.shares * payout.payoutPrice);
  return {
    ...position,
    status: "settled",
    payoutPrice: payout.payoutPrice,
    proceeds,
    pnl: money(proceeds - position.amount),
    settledAt: payout.settledAt || Date.now(),
    winner: payout.winner,
  };
}

export function summarizePositions(positions) {
  const list = Array.isArray(positions) ? positions : [];
  let openCount = 0;
  let openCost = 0;
  let settledCount = 0;
  let profit = 0;
  let loss = 0;
  for (const item of list) {
    if (item.status === "settled") {
      settledCount += 1;
      const pnl = Number(item.pnl) || 0;
      if (pnl > 0) profit += pnl;
      else if (pnl < 0) loss += -pnl;
    } else {
      openCount += 1;
      openCost += Number(item.amount) || 0;
    }
  }
  return {
    openCount,
    openCost: money(openCost),
    settledCount,
    profit: money(profit),
    loss: money(loss),
    net: money(profit - loss),
  };
}

export function heldByMarket(positions) {
  const map = new Map();
  for (const item of positions || []) {
    if (item.status === "settled") continue;
    const list = map.get(item.marketId) || [];
    list.push(item);
    map.set(item.marketId, list);
  }
  return map;
}

function outcomeIndex(market, position) {
  const names = asJson(market?.outcomes, []).map((item) => String(item));
  const tokens = asJson(market?.clobTokenIds, []).map((item) => String(item));
  if (position?.tokenId) {
    const byToken = tokens.findIndex((token) => token && token === position.tokenId);
    if (byToken >= 0) return byToken;
  }
  return names.findIndex((name) => name === position?.outcome);
}

export function quoteFromMarket(market, position) {
  if (!market) return { currentPrice: null, endAt: null };
  const prices = asJson(market.outcomePrices, []).map(Number);
  const index = outcomeIndex(market, position);
  const price = index >= 0 ? prices[index] : NaN;
  return {
    currentPrice: Number.isFinite(price) ? price : null,
    endAt: parseDt(market.endDate) || parseDt(market.umaEndDate) || null,
  };
}

export function quoteFromScan(result, position) {
  const market = (result?.matches || []).find((item) => item.id === position?.marketId);
  if (!market) return { currentPrice: null, endAt: null };
  const outcome = (market.outcomes || []).find((item) => (
    item.name === position.outcome || (position.tokenId && item.tokenId === position.tokenId)
  ));
  const price = Number(outcome?.price);
  const endAt = Number(market.endAt);
  return {
    currentPrice: Number.isFinite(price) ? price : null,
    endAt: Number.isFinite(endAt) && endAt > 0 ? endAt : null,
  };
}

export function markPosition(position, quote = {}) {
  const settled = position?.status === "settled";
  const quoted = Number(quote?.currentPrice);
  const currentPrice = settled
    ? (position.payoutPrice == null ? (Number.isFinite(quoted) ? quoted : null) : Number(position.payoutPrice))
    : (Number.isFinite(quoted) ? quoted : null);
  const endAt = settled
    ? (position.settledAt || quote?.endAt || null)
    : (quote?.endAt || null);
  let markPnl = null;
  if (settled) markPnl = position.pnl == null ? null : Number(position.pnl);
  else if (currentPrice != null && Number.isFinite(Number(position.shares))) {
    markPnl = money(Number(position.shares) * currentPrice - Number(position.amount));
  }
  return {
    ...position,
    currentPrice,
    markPnl,
    endAt,
  };
}

export function markPositions(positions, markets, result) {
  return (positions || []).map((position) => {
    const live = quoteFromMarket(markets?.get(position.marketId), position);
    const scan = quoteFromScan(result, position);
    return markPosition(position, {
      currentPrice: live.currentPrice ?? scan.currentPrice,
      endAt: live.endAt ?? scan.endAt,
    });
  });
}

async function getJson(url) {
  let last;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (resp.status === 429 || resp.status >= 500) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`接口返回 ${resp.status}`);
      return await resp.json();
    } catch (error) {
      last = error;
      await sleep(400 * (attempt + 1));
    }
  }
  throw last || new Error("请求失败");
}

export async function loadMarketsById(ids, { optional = false } = {}) {
  const marketIds = [...new Set((ids || []).filter(Boolean))].slice(0, MAX_SETTLE);
  const markets = new Map();
  for (const id of marketIds) {
    try {
      markets.set(id, await getJson(`${GAMMA_MARKET}/${encodeURIComponent(id)}`));
    } catch (error) {
      if (!optional) throw error;
      markets.set(id, null);
    }
  }
  return markets;
}

export async function settleOpenPositions(positions) {
  const list = Array.isArray(positions) ? positions.map((item) => ({ ...item })) : [];
  const open = list.filter((item) => item.status !== "settled");
  const markets = await loadMarketsById(open.map((item) => item.marketId));
  return list.map((item) => {
    if (item.status === "settled") return item;
    const market = markets.get(item.marketId);
    return market ? settlePosition(item, market) : item;
  });
}
