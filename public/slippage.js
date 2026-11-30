export const COPY_DELAY_SECONDS = 5;
export const COPY_WINDOW_SECONDS = 30;
export const COPY_VERSION = 2;

const DUST = 1e-8;

function quantile(sorted, p) {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const low = Math.floor(pos);
  const high = Math.ceil(pos);
  if (low === high) return sorted[low];
  const weight = pos - low;
  return sorted[low] * (1 - weight) + sorted[high] * weight;
}

function blankCopy(status, side, notional) {
  return { status, side, notional, filledUsdc: 0, slippage: null, cost: 0 };
}

export function simulateCopies(trades, prints) {
  const book = prints
    .map((print, index) => ({
      tokenId: String(print?.tokenId || ""),
      side: String(print?.side || "").toUpperCase(),
      price: Number(print?.price),
      remaining: Number(print?.size),
      timestamp: Number(print?.timestamp),
      index,
    }))
    .filter((print) => (
      print.tokenId
      && (print.side === "BUY" || print.side === "SELL")
      && print.price > DUST
      && print.remaining > DUST
      && Number.isFinite(print.timestamp)
    ))
    .sort((a, b) => a.timestamp - b.timestamp || a.index - b.index);

  const orders = trades.map((trade, index) => ({ trade, index }));
  orders.sort((a, b) => {
    const left = Number(a.trade.timestamp);
    const right = Number(b.trade.timestamp);
    if (left !== right) return left - right;
    return b.index - a.index;
  });

  const results = new Array(trades.length);
  for (const { trade, index } of orders) {
    const side = String(trade?.side || "").toUpperCase();
    const price = Number(trade?.price);
    const size = Number(trade?.size);
    const timestamp = Number(trade?.timestamp);
    const notional = price * size;
    if (!(side === "BUY" || side === "SELL") || !(price > DUST) || !(size > DUST) || !Number.isFinite(timestamp)) {
      results[index] = { status: "skip" };
      continue;
    }
    if (trade.covered === false) {
      results[index] = blankCopy("unread", side, notional);
      continue;
    }
    const start = timestamp + COPY_DELAY_SECONDS;
    const end = start + COPY_WINDOW_SECONDS;
    const tokenId = String(trade.tokenId || "");
    let filledUsdc = 0;
    let filledShares = 0;
    for (const print of book) {
      if (print.timestamp <= start) continue;
      if (print.timestamp > end) break;
      if (print.tokenId !== tokenId || print.side !== side || !(print.remaining > DUST)) continue;
      const room = notional - filledUsdc;
      if (!(room > DUST)) break;
      const availableUsdc = print.price * print.remaining;
      let takeShares = print.remaining;
      let takeUsdc = availableUsdc;
      if (availableUsdc > room + DUST) {
        takeShares = room / print.price;
        takeUsdc = room;
        print.remaining -= takeShares;
      } else {
        print.remaining = 0;
      }
      filledShares += takeShares;
      filledUsdc += takeUsdc;
    }
    if (!(filledShares > DUST)) {
      results[index] = blankCopy("miss", side, notional);
      continue;
    }
    const ourPrice = filledUsdc / filledShares;
    const slippage = side === "BUY" ? ourPrice - price : price - ourPrice;
    results[index] = {
      status: filledUsdc + DUST >= notional ? "filled" : "partial",
      side,
      notional,
      filledUsdc,
      slippage,
      slippageRate: slippage / price,
      cost: slippage * filledShares,
    };
  }
  return results;
}

export function summarizeCopies(trades) {
  const slips = [];
  const rates = [];
  const buySlips = [];
  const sellSlips = [];
  const buyRates = [];
  const sellRates = [];
  let weightedSum = 0;
  let weightedRateSum = 0;
  let filledNotional = 0;
  let cost = 0;
  let attempted = 0;
  let attemptedUsdc = 0;
  let partialFilledUsdc = 0;
  const counts = { filled: 0, partial: 0, miss: 0, unread: 0 };
  const notionals = { filled: 0, partial: 0, miss: 0, unread: 0 };

  for (const trade of trades) {
    const copy = trade?.copy;
    if (!copy || copy.status === "skip") continue;
    const bucket = counts[copy.status] == null ? null : copy.status;
    if (!bucket) continue;
    attempted += 1;
    const notional = Number(copy.notional) || 0;
    attemptedUsdc += notional;
    counts[bucket] += 1;
    notionals[bucket] += notional;
    if (bucket === "partial") partialFilledUsdc += Number(copy.filledUsdc) || 0;
    if (bucket !== "filled" || !Number.isFinite(copy.slippage)) continue;
    slips.push(copy.slippage);
    weightedSum += copy.slippage * notional;
    filledNotional += notional;
    cost += Number(copy.cost) || 0;
    if (copy.side === "BUY") buySlips.push(copy.slippage);
    if (copy.side === "SELL") sellSlips.push(copy.slippage);
    if (!Number.isFinite(copy.slippageRate)) continue;
    rates.push(copy.slippageRate);
    weightedRateSum += copy.slippageRate * notional;
    if (copy.side === "BUY") buyRates.push(copy.slippageRate);
    if (copy.side === "SELL") sellRates.push(copy.slippageRate);
  }

  slips.sort((a, b) => a - b);
  rates.sort((a, b) => a - b);
  buySlips.sort((a, b) => a - b);
  sellSlips.sort((a, b) => a - b);
  buyRates.sort((a, b) => a - b);
  sellRates.sort((a, b) => a - b);
  return {
    attempted,
    attemptedUsdc,
    filled: counts.filled,
    partial: counts.partial,
    miss: counts.miss,
    unread: counts.unread,
    filledUsdc: notionals.filled,
    partialUsdc: notionals.partial,
    partialFilledUsdc,
    missUsdc: notionals.miss,
    unreadUsdc: notionals.unread,
    cost,
    median: quantile(slips, 0.5),
    p75: quantile(slips, 0.75),
    p90: quantile(slips, 0.9),
    weighted: filledNotional > DUST ? weightedSum / filledNotional : null,
    medianRate: quantile(rates, 0.5),
    p75Rate: quantile(rates, 0.75),
    p90Rate: quantile(rates, 0.9),
    weightedRate: filledNotional > DUST && rates.length ? weightedRateSum / filledNotional : null,
    buyMedian: quantile(buySlips, 0.5),
    buyMedianRate: quantile(buyRates, 0.5),
    buyCount: buySlips.length,
    sellMedian: quantile(sellSlips, 0.5),
    sellMedianRate: quantile(sellRates, 0.5),
    sellCount: sellSlips.length,
  };
}
