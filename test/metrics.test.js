import test from "node:test";
import assert from "node:assert/strict";
import {
  buyAmountBuckets,
  buyPriceBuckets,
  buySizeThreshold,
  combinePriceBuckets,
  copyCapitalUsage,
  priceExpectation,
  computeReport,
  domainForMarket,
  marketActivity,
  sharedMarketOverlap,
  tradesAboveNotional,
  tradesWithinDays,
  domainFromTags,
  marketDomain,
  parseAddress,
  parseTime,
  resolvedOutcome,
  settlementOf,
} from "../public/metrics.js";

test("parse address from a profile url", () => {
  assert.equal(parseAddress("https://polymarket.com/profile/0xAbCDEF0123456789abcdef0123456789ABCDEF01"), "0xabcdef0123456789abcdef0123456789abcdef01");
  assert.equal(parseAddress("not an address"), null);
});

test("parse polymarket closed time", () => {
  assert.equal(parseTime("2026-11-08 16:29:18.083135+00"), Math.floor(Date.parse("2026-11-08T16:29:18.083Z") / 1000));
  assert.equal(parseTime(1794149910), 1794149910);
});

test("domain comes only from a gamma category tag", () => {
  assert.equal(domainFromTags([
    { slug: "sports" },
    { slug: "games" },
    { slug: "soccer" },
    { slug: "EPL" },
  ]), "体育");
  assert.equal(domainFromTags([{ slug: "world" }]), "政治");
  assert.equal(domainFromTags([{ slug: "geopolitics" }]), "政治");
  assert.equal(domainFromTags([{ slug: "elections" }]), "政治");
  assert.equal(domainFromTags([{ slug: "crypto" }]), "加密");
  assert.equal(domainFromTags([{ slug: "weather" }]), "天气");
  assert.equal(domainFromTags([{ slug: "soccer" }, { slug: "premier-league" }]), "其他");
  assert.equal(domainFromTags([{ slug: "finance" }]), "其他");
  assert.equal(domainFromTags([{ slug: "taylor-swift", label: "Taylor Swift" }]), "其他");
  assert.equal(domainFromTags([]), "");
  assert.equal(domainForMarket({ sportsMarketType: "moneyline", category: "US-current-affairs" }), "");
  assert.equal(domainForMarket({ tags: [{ slug: "geopolitics" }] }), "");
  assert.equal(domainForMarket({ events: [{ tags: [{ slug: "world" }] }] }), "政治");
  assert.equal(domainForMarket({ events: [{ tags: [{ slug: "finance" }] }] }), "其他");
  assert.equal(domainForMarket({
    tags: [{ slug: "crypto" }],
    events: [{ tags: [{ slug: "games" }, { slug: "sports" }] }],
  }), "体育");
  assert.equal(domainForMarket({ events: [{ tags: [{ slug: "games" }, { slug: "sports" }] }] }), "体育");
});

test("amount filter keeps buys inside the lower and upper bounds", () => {
  const trades = [
    { conditionId: "A", side: "BUY", price: 0.5, size: 10 },
    { conditionId: "A", side: "SELL", price: 0.9, size: 10 },
    { conditionId: "A", side: "BUY", price: 0.2, size: 10 },
    { conditionId: "b", side: "BUY", price: 1, size: 4 },
    { conditionId: "b", side: "SELL", price: 1, size: 5 },
  ];
  const kept = tradesAboveNotional(trades, 4);
  assert.deepEqual(kept.map((trade) => [trade.conditionId, trade.side]), [["A", "BUY"]]);
  assert.equal(tradesAboveNotional(trades, 5).length, 0);
  assert.equal(tradesAboveNotional(trades, null), trades);
  assert.deepEqual(tradesAboveNotional(trades, null, 4).map((trade) => trade.size), [10]);
  assert.deepEqual(tradesAboveNotional(trades, 1, 5).map((trade) => trade.size), [10, 4]);
  assert.equal(tradesAboveNotional(trades, 4, 4).length, 0);
});

test("a time window drops fills outside it and keeps the recent fill in the same market", () => {
  const now = 1_000_000;
  const day = 86400;
  const trades = [
    { conditionId: "A", timestamp: now - 10 * day },
    { conditionId: "A", timestamp: now - 40 * day },
    { conditionId: "B", timestamp: now - 40 * day },
    { conditionId: "C", timestamp: now },
    { conditionId: "D" },
  ];
  assert.deepEqual(tradesWithinDays(trades, 30, now).map((trade) => trade.conditionId), ["A", "C"]);
  assert.equal(tradesWithinDays(trades, 0, now), trades);
  assert.equal(tradesWithinDays([{ conditionId: "E", timestamp: now - 30 * day }], 30, now).length, 1);
  assert.equal(tradesWithinDays([{ conditionId: "F", timestamp: now - 30 * day - 1 }], 30, now).length, 0);
});

test("buy amount is grouped by price in steps of 0.2", () => {
  const trades = [
    { side: "BUY", price: 0.19, size: 10 },
    { side: "BUY", price: 0.2, size: 10 },
    { side: "BUY", price: 0.4, size: 5 },
    { side: "BUY", price: 1, size: 4 },
    { side: "BUY", price: 1.2, size: 1 },
    { side: "SELL", price: 0.5, size: 100 },
  ];
  const rows = buyPriceBuckets(trades);
  const byLabel = new Map(rows.map((row) => [row.label, row]));
  assert.equal(byLabel.get("小于 0.20").count, 1);
  assert.ok(Math.abs(byLabel.get("小于 0.20").usdc - 1.9) < 1e-9);
  assert.equal(byLabel.get("0.20–0.40").count, 1);
  assert.ok(Math.abs(byLabel.get("0.20–0.40").usdc - 2) < 1e-9);
  assert.equal(byLabel.get("0.40–0.60").count, 1);
  assert.equal(byLabel.get("0.60–0.80").count, 0);
  assert.equal(byLabel.get("0.80–1.00").count, 1);
  assert.ok(Math.abs(byLabel.get("0.80–1.00").usdc - 4) < 1e-9);
  assert.equal(byLabel.get("1.00–1.20").count, 0);
  assert.equal(byLabel.get("1.20–1.40").count, 1);
  const total = 1.9 + 2 + 2 + 4 + 1.2;
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.usdc, 0) - total) < 1e-9);
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.share, 0) - 1) < 1e-9);
});

test("copy capital peaks while positions overlap and releases cost on sell or settlement", () => {
  const trades = [
    { conditionId: "A", outcome: "Yes", side: "BUY", price: 0.5, size: 100, timestamp: 10 },
    { conditionId: "A", outcome: "Yes", side: "BUY", price: 0.5, size: 200, timestamp: 20 },
    { conditionId: "A", outcome: "Yes", side: "SELL", price: 0.9, size: 100, timestamp: 30 },
    { conditionId: "B", outcome: "Yes", side: "BUY", price: 0.4, size: 100, timestamp: 50 },
  ];
  const info = new Map([
    ["a", { settled: true, settledAt: 40 }],
    ["b", { settled: false, settledAt: null }],
  ]);
  const open = copyCapitalUsage(trades, info, { ratioPercent: 10, nowSeconds: 100 });
  assert.equal(open.ready, true);
  assert.ok(Math.abs(open.peak - 15) < 1e-9);
  assert.equal(open.peakAt, 20);
  assert.ok(Math.abs(open.current - 4) < 1e-9);
  assert.equal(open.copied, 3);
  assert.equal(open.skipped, 0);
  assert.ok(Math.abs(open.p50 - 4) < 1e-9);
  assert.ok(Math.abs(open.p75 - 5) < 1e-9);
  assert.ok(Math.abs(open.p90 - 15) < 1e-9);

  const filtered = copyCapitalUsage(trades, info, { ratioPercent: 10, minimum: 60 });
  assert.ok(Math.abs(filtered.peak - 10) < 1e-9);
  assert.ok(Math.abs(filtered.current) < 1e-9);
  assert.equal(filtered.copied, 1);
  assert.equal(filtered.skipped, 2);

  const boundary = copyCapitalUsage(trades, info, { ratioPercent: 10, minimum: 50 });
  assert.equal(boundary.copied, 2);
  assert.equal(boundary.skipped, 1);
  assert.equal(copyCapitalUsage(trades, info, {}).ready, false);
});

test("copy capital percentiles weight the time each level lasts", () => {
  const held = copyCapitalUsage([
    { conditionId: "A", outcome: "Yes", side: "BUY", price: 1, size: 10, timestamp: 1 },
    { conditionId: "A", outcome: "Yes", side: "BUY", price: 1, size: 90, timestamp: 91 },
  ], new Map(), { ratioPercent: 100, nowSeconds: 101 });
  assert.ok(Math.abs(held.peak - 100) < 1e-9);
  assert.ok(Math.abs(held.p50 - 10) < 1e-9);
  assert.ok(Math.abs(held.p75 - 10) < 1e-9);
  assert.ok(Math.abs(held.p90 - 10) < 1e-9);

  const flat = copyCapitalUsage([
    { conditionId: "A", outcome: "Yes", side: "BUY", price: 1, size: 10, timestamp: 10 },
  ], new Map([["a", { settled: true, settledAt: 20 }]]), { ratioPercent: 100, nowSeconds: 110 });
  assert.ok(Math.abs(flat.peak - 10) < 1e-9);
  assert.ok(Math.abs(flat.current) < 1e-9);
  assert.ok(Math.abs(flat.p50) < 1e-9);
  assert.ok(Math.abs(flat.p90) < 1e-9);
});

test("single-buy copy threshold uses the upper tail of each fill", () => {
  const trades = [5, 10, 20, 30, 40, 50, 100, 200, 300, 400, 2000].map((size) => ({ side: "BUY", price: 1, size }));
  trades.push({ side: "SELL", price: 1, size: 9000 });
  trades.push({ side: "BUY", price: 0, size: 100 });
  const row = buySizeThreshold(trades);
  assert.equal(row.count, 11);
  assert.equal(row.median, 50);
  assert.equal(row.p75, 250);
  assert.equal(row.p90, 400);
  assert.equal(row.above, 1);
  assert.ok(Math.abs(row.aboveShare - 1 / 11) < 1e-9);
  assert.equal(row.ratio, 8);
  assert.equal(row.separates, true);
  const tight = buySizeThreshold([10, 12, 14, 16, 18, 20, 22, 24].map((size) => ({ side: "BUY", price: 1, size })));
  assert.equal(tight.separates, false);
  assert.ok(tight.ratio < 2);
  const empty = buySizeThreshold([]);
  assert.equal(empty.count, 0);
  assert.equal(empty.p90, null);
  assert.equal(empty.separates, false);
});

test("combined price bands weight the average and count a market once", () => {
  const rows = buyPriceBuckets([
    { conditionId: "A", side: "BUY", price: 0.3, size: 10 },
    { conditionId: "A", side: "BUY", price: 0.5, size: 10 },
    { conditionId: "B", side: "BUY", price: 0.5, size: 10 },
    { conditionId: "C", side: "BUY", price: 0.1, size: 20 },
  ], new Map([
    ["a", { decided: true, win: true }],
    ["b", { decided: true, win: false }],
    ["c", { decided: false, win: false }],
  ]));
  const byLabel = new Map(rows.map((row) => [row.label, row]));
  const merged = combinePriceBuckets([byLabel.get("0.20–0.40"), byLabel.get("0.40–0.60")]);
  assert.deepEqual(merged.labels, ["0.20–0.40", "0.40–0.60"]);
  assert.equal(merged.count, 3);
  assert.ok(Math.abs(merged.usdc - 13) < 1e-9);
  assert.ok(Math.abs(merged.avgPrice - 13 / 30) < 1e-9);
  assert.ok(Math.abs(merged.share - 13 / 15) < 1e-9);
  assert.equal(merged.markets, 2);
  assert.equal(merged.decided, 2);
  assert.equal(merged.wins, 1);
  assert.equal(merged.winRate, 0.5);
  assert.ok(Math.abs(merged.expectation - (0.5 - 13 / 30)) < 1e-9);
  const all = combinePriceBuckets([byLabel.get("小于 0.20"), byLabel.get("0.20–0.40"), byLabel.get("0.40–0.60")]);
  assert.equal(all.markets, 3);
  assert.equal(all.decided, 2);
  assert.equal(all.wins, 1);
});

test("price band average is weighted by shares", () => {
  const rows = buyPriceBuckets([
    { side: "BUY", price: 0.1, size: 10 },
    { side: "BUY", price: 0.15, size: 30 },
    { side: "SELL", price: 0.1, size: 100 },
  ]);
  const low = rows.find((row) => row.label === "小于 0.20");
  const empty = rows.find((row) => row.label === "0.20–0.40");
  assert.ok(Math.abs(low.avgPrice - 0.1375) < 1e-9);
  assert.equal(empty.avgPrice, null);
});

test("each price band splits its own buys into 20 percent amount bands", () => {
  const trades = [
    { conditionId: "A", side: "BUY", price: 0.5, size: 10 },
    { conditionId: "A", side: "BUY", price: 0.5, size: 20 },
    { conditionId: "B", side: "BUY", price: 0.5, size: 100 },
    { conditionId: "C", side: "BUY", price: 0.1, size: 200 },
    { conditionId: "D", side: "SELL", price: 0.5, size: 1000 },
  ];
  const rows = buyPriceBuckets(trades, new Map([
    ["a", { decided: true, win: true }],
    ["b", { decided: true, win: false }],
    ["c", { decided: false, win: false }],
  ]));
  const mid = new Map(rows.find((row) => row.label === "0.40–0.60").amounts.map((row) => [row.label, row]));
  const low = new Map(rows.find((row) => row.label === "小于 0.20").amounts.map((row) => [row.label, row]));
  assert.equal(mid.get("0–20%").count, 1);
  assert.ok(Math.abs(mid.get("0–20%").avgAmount - 5) < 1e-9);
  assert.equal(mid.get("20–40%").count, 1);
  assert.equal(mid.get("80–100%").count, 1);
  assert.ok(Math.abs(mid.get("80–100%").to - 50) < 1e-9);
  assert.equal(mid.get("80–100%").markets, 1);
  assert.equal(mid.get("80–100%").wins, 0);
  assert.equal(mid.get("0–20%").wins, 1);
  assert.equal(low.get("80–100%").count, 1);
  assert.ok(Math.abs(low.get("80–100%").to - 20) < 1e-9);
  assert.equal(low.get("0–20%").count, 0);
  assert.equal(low.get("80–100%").decided, 0);
  assert.equal(low.get("80–100%").expectation, null);
  assert.ok(Math.abs(mid.get("0–20%").expectation - 0.5) < 1e-9);
  assert.ok(Math.abs(mid.get("80–100%").expectation - -0.5) < 1e-9);
  const midShare = rows.find((row) => row.label === "0.40–0.60").amounts.reduce((sum, row) => sum + row.share, 0);
  assert.ok(Math.abs(midShare - 1) < 1e-9);
});

test("expectation uses average price and win rate", () => {
  const avgPrice = 0.9021;
  const winRate = 0.907;
  assert.ok(Math.abs(priceExpectation(avgPrice, winRate) - 0.0049) < 1e-12);
  assert.equal(priceExpectation(null, winRate), null);
  assert.equal(priceExpectation(avgPrice, null), null);
  const rows = buyPriceBuckets([
    { conditionId: "A", side: "BUY", price: avgPrice, size: 1 },
  ], new Map([["a", { decided: true, win: true }]]));
  const band = rows.find((row) => row.count === 1);
  assert.ok(Math.abs(band.expectation - (1 - avgPrice)) < 1e-12);
  const amounts = buyAmountBuckets([
    { conditionId: "A", side: "BUY", price: 0.8, size: 10 },
    { conditionId: "B", side: "BUY", price: 0.4, size: 10 },
  ], new Map([
    ["a", { decided: true, win: true }],
    ["b", { decided: true, win: false }],
  ]));
  const high = amounts.trades.find((row) => row.label === "80–100%");
  assert.ok(Math.abs(high.avgPrice - 0.8) < 1e-12);
  assert.ok(Math.abs(high.expectation - ((1 - 0.8) * 1 - 0.8 * 0)) < 1e-12);
  assert.equal(amounts.markets.find((row) => row.count === 0).expectation, null);
});

test("buy amount bands are 20 percent of the largest buy", () => {
  const trades = [
    { conditionId: "A", side: "BUY", price: 0.5, size: 40 },
    { conditionId: "A", side: "BUY", price: 0.5, size: 160 },
    { conditionId: "B", side: "BUY", price: 1, size: 20 },
    { conditionId: "C", side: "BUY", price: 1, size: 100 },
    { conditionId: "E", side: "BUY", price: 1, size: 10 },
    { conditionId: "D", side: "SELL", price: 1, size: 500 },
  ];
  const buckets = buyAmountBuckets(trades);
  const markets = new Map(buckets.markets.map((row) => [row.label, row]));
  const fills = new Map(buckets.trades.map((row) => [row.label, row]));
  assert.equal(markets.get("0–20%").count, 1);
  assert.equal(markets.get("20–40%").count, 1);
  assert.equal(markets.get("80–100%").count, 2);
  assert.ok(Math.abs(markets.get("80–100%").to - 100) < 1e-9);
  assert.equal(fills.get("0–20%").count, 1);
  assert.equal(fills.get("20–40%").count, 2);
  assert.equal(fills.get("80–100%").count, 2);
  assert.equal(buckets.markets.reduce((sum, row) => sum + row.count, 0), 4);
  assert.equal(buckets.trades.reduce((sum, row) => sum + row.count, 0), 5);
  assert.ok(Math.abs(buckets.trades.reduce((sum, row) => sum + row.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(markets.get("0–20%").avgAmount - 10) < 1e-9);
  assert.ok(Math.abs(markets.get("80–100%").avgAmount - 100) < 1e-9);
  assert.equal(markets.get("40–60%").avgAmount, null);
  assert.ok(Math.abs(fills.get("20–40%").avgAmount - 20) < 1e-9);
  assert.ok(Math.abs(fills.get("80–100%").avgAmount - 90) < 1e-9);
});

test("bucket win rate counts each decided market once", () => {
  const trades = [
    { conditionId: "A", side: "BUY", price: 0.1, size: 10 },
    { conditionId: "A", side: "BUY", price: 0.9, size: 10 },
    { conditionId: "B", side: "BUY", price: 0.9, size: 100 },
    { conditionId: "C", side: "BUY", price: 0.9, size: 100 },
  ];
  const results = new Map([
    ["a", { decided: true, win: true }],
    ["b", { decided: true, win: false }],
    ["c", { decided: false, win: false }],
  ]);
  const prices = buyPriceBuckets(trades, results);
  const low = prices.find((row) => row.label === "小于 0.20");
  const high = prices.find((row) => row.label === "0.80–1.00");
  assert.equal(low.markets, 1);
  assert.equal(low.wins, 1);
  assert.equal(low.decided, 1);
  assert.equal(high.markets, 3);
  assert.equal(high.decided, 2);
  assert.equal(high.wins, 1);
  const amounts = buyAmountBuckets(trades, results);
  const marketLow = amounts.markets.find((row) => row.label === "0–20%");
  const marketHigh = amounts.markets.find((row) => row.label === "80–100%");
  assert.equal(marketLow.wins, 1);
  assert.equal(marketLow.decided, 1);
  assert.equal(marketHigh.markets, 2);
  assert.equal(marketHigh.decided, 1);
  assert.equal(marketHigh.wins, 0);
  const tradeHigh = amounts.trades.find((row) => row.label === "80–100%");
  assert.equal(tradeHigh.count, 2);
  assert.equal(tradeHigh.markets, 2);
  assert.equal(tradeHigh.decided, 1);
  assert.equal(tradeHigh.wins, 0);
});

test("legacy closed markets count as settled, proposed markets do not", () => {
  assert.equal(settlementOf({ umaResolutionStatus: "resolved", closedTime: "2026-11-08 16:29:18+00" }).settled, true);
  assert.equal(settlementOf({ umaResolutionStatus: "proposed", closed: true, closedTime: "2026-11-08 16:29:18+00" }).settled, false);
  assert.equal(settlementOf({ closed: true, closedTime: "2020-11-02 16:31:01+00" }).settled, true);
  assert.equal(settlementOf({ closed: false }).settled, false);
});

test("metrics over a known book of trades", () => {
  const info = new Map([
    ["a", { domain: "体育", settled: true, settledAt: 1000 }],
    ["b", { domain: "政治", settled: true, settledAt: 500 }],
    ["c", { domain: "加密", settled: false, settledAt: null }],
    ["d", { domain: "体育", settled: true, settledAt: 500 }],
    ["e", { domain: "金融", settled: true, settledAt: 500 }],
    ["f", { domain: "科技", settled: true, settledAt: 100 }],
  ]);
  const trades = [
    { conditionId: "a", tokenId: "a-yes", side: "BUY", size: 10, price: 0.4, timestamp: 100 },
    { conditionId: "a", tokenId: "a-yes", side: "BUY", size: 10, price: 0.6, timestamp: 200 },
    { conditionId: "a", tokenId: "a-yes", side: "SELL", size: 10, price: 0.8, timestamp: 300 },
    { conditionId: "b", tokenId: "b-yes", side: "BUY", size: 5, price: 0.2, timestamp: 100 },
    { conditionId: "d", tokenId: "d-yes", side: "SELL", size: 2, price: 0.5, timestamp: 50 },
    { conditionId: "d", tokenId: "d-yes", side: "BUY", size: 4, price: 0.3, timestamp: 100 },
    { conditionId: "c", tokenId: "c-yes", side: "BUY", size: 7, price: 0.9, timestamp: 100 },
    { conditionId: "e", tokenId: "e-yes", side: "BUY", size: 3, price: 0.5, timestamp: 100 },
    { conditionId: "e", tokenId: "e-yes", side: "SELL", size: 3, price: 1, timestamp: 600 },
    { conditionId: "f", tokenId: "f-yes", side: "BUY", size: 8, price: 0.25, timestamp: 200 },
    { conditionId: "b", tokenId: "b-no", side: "SELL", size: 1, price: 0.4, timestamp: 150 },
  ];

  const report = computeReport(trades, info);

  assert.equal(report.buys.count, 7);
  assert.equal(report.sells.count, 4);
  assert.equal(report.buys.shares, 47);
  assert.equal(report.sells.shares, 16);
  assert.ok(Math.abs(report.buys.usdc - 22) < 1e-9);
  assert.ok(Math.abs(report.avgBuyCost - 22 / 47) < 1e-9);
  assert.ok(Math.abs(report.avgBuyAmount - 22 / 7) < 1e-9);

  // A sell matches the first lot: 10 * 200s. The other 10 shares are held to 1000: 10 * 800s.
  // B's No sell is another token, so the 5 Yes shares are held to 500: 5 * 400s.
  // D's early sell has no lot. The later 4 shares are held to 500: 4 * 400s.
  // E is sold after settlement: 3 * 500s. F is bought after settlement and stays out.
  const weighted = 10 * 200 + 10 * 800 + 5 * 400 + 4 * 400 + 3 * 500;
  const weight = 32;
  assert.ok(Math.abs(report.avgHoldSeconds - weighted / weight) < 1e-9);
  assert.ok(Math.abs(report.holdShares - weight) < 1e-9);
  assert.ok(Math.abs(report.openShares - 7) < 1e-9);
  assert.ok(Math.abs(report.unmatchedSellShares - 3) < 1e-9);
  assert.ok(Math.abs(report.boughtAfterShares - 8) < 1e-9);

  assert.equal(report.holdToSettlement.settled, 5);
  assert.equal(report.holdToSettlement.qualified, 2);
  assert.equal(report.holdToSettlement.soldBeforeSettlement, 2);
  assert.equal(report.holdToSettlement.boughtAfter, 1);
  assert.equal(report.holdToSettlement.noBuy, 0);
  const sports = report.categories.find((item) => item.name === "体育");
  assert.equal(sports.count, 2);
  assert.equal(sports.trades.length, 5);
  assert.equal(sports.trades[0].timestamp, 300);
  assert.equal(sports.trades[0].side, "SELL");
  assert.equal(report.categories.find((item) => item.name === "政治").trades.length, 2);
  assert.equal(report.categories.reduce((sum, item) => sum + item.count, 0), 6);
});

test("a partial sell before settlement is not hold-to-settlement", () => {
  const info = new Map([["a", { domain: "体育", settled: true, settledAt: 1000 }]]);
  const report = computeReport([
    { conditionId: "a", tokenId: "a", side: "BUY", size: 10, price: 0.4, timestamp: 100 },
    { conditionId: "a", tokenId: "a", side: "SELL", size: 1, price: 0.5, timestamp: 200 },
  ], info);
  assert.equal(report.holdToSettlement.qualified, 0);
  assert.equal(report.holdToSettlement.soldBeforeSettlement, 1);
});

test("resolved outcome is the winning token, and unsettled markets stay blank", () => {
  const market = { outcomes: "[\"Yes\", \"No\"]", outcomePrices: "[\"1\", \"0\"]" };
  assert.equal(resolvedOutcome(market, true), "Yes");
  assert.equal(resolvedOutcome(market, false), "");
  assert.equal(resolvedOutcome({ outcomes: "[\"Yes\", \"No\"]", outcomePrices: "[\"0\", \"0\"]" }, true), "");
});

test("trade rows carry the market result only after settlement", () => {
  const info = new Map([
    ["a", { domain: "体育", settled: true, settledAt: 1000, result: "Yes" }],
    ["c", { domain: "加密", settled: false, settledAt: null, result: "Yes" }],
  ]);
  const report = computeReport([
    { conditionId: "a", tokenId: "a", side: "BUY", size: 1, price: 0.4, timestamp: 100, outcome: "Yes" },
    { conditionId: "c", tokenId: "c", side: "BUY", size: 1, price: 0.4, timestamp: 100, outcome: "No" },
  ], info);
  assert.equal(report.categories.find((item) => item.name === "体育").trades[0].result, "Yes");
  assert.equal(report.categories.find((item) => item.name === "加密").trades[0].result, "");
});

test("closed markets score profit, win rate, and daily risk ratios", () => {
  const day = 1_728_000_000;
  const info = new Map([
    ["win", { domain: "体育", settled: true, settledAt: day + 10, result: "Yes" }],
    ["loss", { domain: "政治", settled: true, settledAt: day + 86400 + 10, result: "No" }],
    ["flip", { domain: "体育", settled: false, settledAt: null, result: "" }],
    ["open", { domain: "加密", settled: false, settledAt: null, result: "" }],
  ]);
  const report = computeReport([
    { conditionId: "win", tokenId: "win-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: day, title: "Win market" },
    { conditionId: "win", tokenId: "win-yes", outcome: "Yes", side: "SELL", size: 4, price: 0.8, timestamp: day + 1, title: "Win market" },
    { conditionId: "loss", tokenId: "loss-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.3, timestamp: day + 86400, title: "Loss market" },
    { conditionId: "flip", tokenId: "flip-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: day + 2, title: "Flip" },
    { conditionId: "flip", tokenId: "flip-yes", outcome: "Yes", side: "SELL", size: 10, price: 0.7, timestamp: day + 3, title: "Flip" },
    { conditionId: "open", tokenId: "open-yes", outcome: "Yes", side: "BUY", size: 5, price: 0.5, timestamp: day + 4, title: "Open" },
  ], info);
  const perf = report.performance;

  assert.ok(Math.abs(perf.pnl - 5.2) < 1e-9);
  assert.equal(perf.decided, 3);
  assert.equal(perf.wins, 2);
  assert.equal(perf.losses, 1);
  assert.equal(perf.open, 1);
  assert.equal(perf.activeDays, 2);
  assert.equal(perf.firstTradeAt, day);
  assert.ok(Math.abs(perf.grossProfit - 8.2) < 1e-9);
  assert.ok(Math.abs(perf.grossLoss - 3) < 1e-9);
  assert.ok(Math.abs(perf.avgWin - 4.1) < 1e-9);
  assert.ok(Math.abs(perf.avgLoss - 3) < 1e-9);
  assert.ok(Math.abs(perf.payoffRatio - 4.1 / 3) < 1e-9);
  assert.ok(Math.abs(perf.expectancy - 5.2 / 3) < 1e-9);
  assert.ok(Math.abs(perf.profitFactor - 8.2 / 3) < 1e-9);
  assert.ok(Math.abs(perf.returnRate - 5.2 / 11) < 1e-9);
  assert.equal(perf.topWinners.length, 2);
  assert.equal(perf.topWinners[0].title, "Win market");
  assert.ok(Math.abs(perf.topWinners[0].pnl - 5.2) < 1e-9);
  assert.ok(Math.abs(perf.topWinners[0].share - 5.2 / 8.2) < 1e-9);
  assert.ok(Math.abs(perf.topWinners[0].avgBuyCost - 0.4) < 1e-9);
  assert.ok(Math.abs(perf.topWinners[0].avgHoldDays - 6.4 / 86400) < 1e-12);
  assert.ok(Math.abs(perf.topWinners[1].avgBuyCost - 0.4) < 1e-9);
  assert.ok(Math.abs(perf.topWinners[1].avgHoldDays - 1 / 86400) < 1e-12);
  assert.equal(perf.topVolume.length, 4);
  assert.equal(perf.topVolume[0].title, "Flip");
  assert.ok(Math.abs(perf.topVolume[0].notional - 11) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[0].share - 11 / 23.7) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[0].avgBuyCost - 0.4) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[0].pnl - 3) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[1].notional - 7.2) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[1].pnl - 5.2) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[2].pnl - -3) < 1e-9);
  assert.equal(perf.topVolume[3].title, "Open");
  assert.ok(Math.abs(perf.topVolume[3].notional - 2.5) < 1e-9);
  assert.equal(perf.topVolume[3].pnl, null);
  const sportsCategory = report.categories.find((item) => item.name === "体育");
  assert.equal(sportsCategory.wins, 2);
  assert.ok(Math.abs(sportsCategory.profit - 8.2) < 1e-9);
  assert.ok(Math.abs(sportsCategory.profitShare - 8.2 / 5.2) < 1e-9);
  const politicsCategory = report.categories.find((item) => item.name === "政治");
  assert.ok(Math.abs(politicsCategory.profit - -3) < 1e-9);
  assert.ok(Math.abs(politicsCategory.profitShare - -3 / 5.2) < 1e-9);
  assert.equal(report.categories.find((item) => item.name === "加密").profit, 0);
  assert.equal(report.categories.find((item) => item.name === "体育").decided, 2);
  assert.equal(report.categories.find((item) => item.name === "政治").wins, 0);
  assert.equal(report.categories.find((item) => item.name === "政治").decided, 1);
  assert.equal(report.categories.find((item) => item.name === "加密").decided, 0);
  const sportsPnl = report.categories.find((item) => item.name === "体育").pnlByMarket;
  assert.ok(Math.abs(sportsPnl.get("win").pnl - 5.2) < 1e-9);
  assert.equal(sportsPnl.get("win").open, false);
  assert.ok(Math.abs(sportsPnl.get("win").buyCost - 4) < 1e-9);
  assert.ok(Math.abs(sportsPnl.get("win").returnRate - 1.3) < 1e-9);
  assert.ok(Math.abs(sportsPnl.get("win").annualized - (2.3 ** 365 - 1)) / (2.3 ** 365) < 1e-9);
  assert.equal(sportsPnl.get("win").holdSeconds, 10);
  assert.equal(sportsPnl.get("flip").holdSeconds, 1);
  assert.ok(Math.abs(sportsPnl.get("flip").pnl - 3) < 1e-9);
  assert.equal(sportsPnl.get("flip").open, false);
  assert.ok(Math.abs(sportsPnl.get("flip").buyCost - 4) < 1e-9);
  assert.ok(Math.abs(sportsPnl.get("flip").returnRate - 0.75) < 1e-9);
  assert.ok(Math.abs(sportsPnl.get("flip").annualized - (1.75 ** 365 - 1)) < 1e-4);
  const lossPnl = report.categories.find((item) => item.name === "政治").pnlByMarket.get("loss");
  assert.ok(Math.abs(lossPnl.pnl - -3) < 1e-9);
  assert.ok(Math.abs(lossPnl.buyCost - 3) < 1e-9);
  assert.ok(Math.abs(lossPnl.returnRate - -1) < 1e-9);
  assert.equal(lossPnl.annualized, null);
  const openPnl = report.categories.find((item) => item.name === "加密").pnlByMarket.get("open");
  assert.equal(openPnl.pnl, null);
  assert.equal(openPnl.open, true);
  assert.ok(Math.abs(openPnl.buyCost - 2.5) < 1e-9);
  assert.equal(openPnl.returnRate, null);
  assert.equal(openPnl.annualized, null);

  const mean = 2.6;
  const deviation = Math.sqrt(62.72);
  const downside = Math.sqrt(9 / 2);
  assert.equal(perf.sampleDays, 2);
  assert.ok(Math.abs(perf.sharpe - (mean / deviation) * Math.sqrt(365)) < 1e-9);
  assert.ok(Math.abs(perf.sortino - (mean / downside) * Math.sqrt(365)) < 1e-9);
});

test("a winner's buy cost is size-weighted and holding days follow the closed shares", () => {
  const info = new Map([
    ["m", { domain: "体育", settled: true, settledAt: 86400 * 3, result: "Yes" }],
  ]);
  const report = computeReport([
    { conditionId: "m", tokenId: "yes", outcome: "Yes", side: "BUY", size: 10, price: 0.2, timestamp: 0, title: "M" },
    { conditionId: "m", tokenId: "yes", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: 86400, title: "M" },
    { conditionId: "m", tokenId: "yes", outcome: "Yes", side: "SELL", size: 10, price: 0.9, timestamp: 86400 * 2, title: "M" },
  ], info);
  const winner = report.performance.topWinners[0];
  assert.ok(Math.abs(winner.avgBuyCost - 0.3) < 1e-9);
  assert.ok(Math.abs(winner.avgHoldDays - 2) < 1e-9);
});

test("a sell without a prior buy is not counted as profit", () => {
  const report = computeReport([
    { conditionId: "a", tokenId: "a", outcome: "Yes", side: "SELL", size: 5, price: 0.9, timestamp: 100 },
  ], new Map([["a", { domain: "体育", settled: true, settledAt: 200, result: "Yes" }]]));
  assert.equal(report.performance.decided, 0);
  assert.equal(report.performance.pnl, 0);
  assert.equal(report.performance.topWinners.length, 0);
  assert.equal(report.performance.topVolume.length, 1);
  assert.ok(Math.abs(report.performance.topVolume[0].notional - 4.5) < 1e-9);
  assert.equal(report.performance.topVolume[0].avgBuyCost, null);
  assert.equal(report.performance.topVolume[0].pnl, null);
});

test("an unsettled position marks unsold shares at the current token price", () => {
  const report = computeReport([
    { conditionId: "a", tokenId: "yes-token", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: 100, title: "Open mark" },
    { conditionId: "a", tokenId: "yes-token", outcome: "Yes", side: "SELL", size: 4, price: 0.9, timestamp: 200, title: "Open mark" },
  ], new Map([["a", {
    domain: "体育",
    settled: false,
    settledAt: null,
    result: "",
    prices: { Yes: 0.2 },
    tokenPrices: { "yes-token": 0.5 },
  }]]));
  assert.equal(report.performance.decided, 0);
  assert.equal(report.performance.open, 1);
  assert.equal(report.performance.pnl, 0);
  const sportsCategory = report.categories.find((item) => item.name === "体育");
  assert.ok(Math.abs(sportsCategory.profit - 2.6) < 1e-9);
  assert.ok(Math.abs(sportsCategory.profitShare - 1) < 1e-9);
  const entry = sportsCategory.pnlByMarket.get("a");
  assert.equal(entry.open, true);
  assert.ok(Math.abs(entry.pnl - 2.6) < 1e-9);
  assert.ok(Math.abs(entry.buyCost - 4) < 1e-9);
  assert.ok(Math.abs(entry.returnRate - 0.65) < 1e-9);
  const seconds = Math.max(Math.floor(Date.now() / 1000) - 100, 86400);
  const annualized = 1.65 ** ((365 * 86400) / seconds) - 1;
  assert.ok(Math.abs(entry.annualized - annualized) < 1e-6);
});

test("an open position is excluded even when the sold part is profitable", () => {
  const report = computeReport([
    { conditionId: "a", tokenId: "a", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: 100 },
    { conditionId: "a", tokenId: "a", outcome: "Yes", side: "SELL", size: 4, price: 0.9, timestamp: 200 },
  ], new Map([["a", { domain: "体育", settled: false, settledAt: null, result: "" }]]));
  assert.equal(report.performance.decided, 0);
  assert.equal(report.performance.open, 1);
  assert.equal(report.performance.pnl, 0);
  assert.equal(report.performance.sharpe, null);
});

test("one domain recomputes its own profit and volume denominators", () => {
  const day = 1_728_000_000;
  const info = new Map([
    ["win", { domain: "体育", settled: true, settledAt: day + 10, result: "Yes" }],
    ["loss", { domain: "政治", settled: true, settledAt: day + 86400 + 10, result: "No" }],
    ["flip", { domain: "体育", settled: false, settledAt: null, result: "" }],
    ["open", { domain: "加密", settled: false, settledAt: null, result: "" }],
  ]);
  const trades = [
    { conditionId: "win", tokenId: "win-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: day, title: "Win market" },
    { conditionId: "win", tokenId: "win-yes", outcome: "Yes", side: "SELL", size: 4, price: 0.8, timestamp: day + 1, title: "Win market" },
    { conditionId: "loss", tokenId: "loss-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.3, timestamp: day + 86400, title: "Loss market" },
    { conditionId: "flip", tokenId: "flip-yes", outcome: "Yes", side: "BUY", size: 10, price: 0.4, timestamp: day + 2, title: "Flip" },
    { conditionId: "flip", tokenId: "flip-yes", outcome: "Yes", side: "SELL", size: 10, price: 0.7, timestamp: day + 3, title: "Flip" },
    { conditionId: "open", tokenId: "open-yes", outcome: "Yes", side: "BUY", size: 5, price: 0.5, timestamp: day + 4, title: "Open" },
  ];
  const sports = computeReport(trades.filter((trade) => marketDomain(info, trade.conditionId) === "体育"), info);
  const perf = sports.performance;

  assert.equal(sports.marketCount, 2);
  assert.equal(sports.buys.count, 2);
  assert.equal(perf.decided, 2);
  assert.equal(perf.losses, 0);
  assert.equal(perf.profitFactor, null);
  assert.ok(Math.abs(perf.pnl - 8.2) < 1e-9);
  assert.ok(Math.abs(perf.grossProfit - 8.2) < 1e-9);
  assert.equal(perf.topWinners.length, 2);
  assert.ok(perf.topWinners.every((market) => market.domain === "体育"));
  assert.ok(Math.abs(perf.topWinners[0].share - 5.2 / 8.2) < 1e-9);
  assert.equal(perf.topVolume.length, 2);
  assert.ok(Math.abs(perf.topVolume.reduce((sum, market) => sum + market.share, 0) - 1) < 1e-9);
  assert.ok(Math.abs(perf.topVolume[0].notional - 11) < 1e-9);
  assert.equal(marketDomain(info, "missing"), "");
});

test("shared markets are counted by union and by each address", () => {
  const left = marketActivity([
    { conditionId: "Shared", side: "BUY", size: 100, price: 0.4, title: "共同" },
    { conditionId: "shared", side: "SELL", size: 20, price: 0.6 },
    { conditionId: "only-left", side: "BUY", size: 50, price: 0.5 },
    { conditionId: "skip", side: "HOLD", size: 10, price: 1 },
  ]);
  const right = marketActivity([
    { conditionId: "shared", side: "BUY", size: 80, price: 0.3 },
    { conditionId: "only-right", side: "BUY", size: 10, price: 0.9 },
  ]);
  const overlap = sharedMarketOverlap(left, right);
  assert.equal(left.get("shared").notional, 52);
  assert.equal(overlap.sharedCount, 1);
  assert.equal(overlap.unionCount, 3);
  assert.equal(overlap.countShare, 1 / 3);
  assert.equal(overlap.leftCountShare, 1 / 2);
  assert.equal(overlap.rightCountShare, 1 / 2);
  assert.equal(overlap.sharedNotional, 76);
  assert.equal(overlap.totalNotional, 110);
  assert.equal(overlap.amountShare, 76 / 110);
  assert.equal(overlap.leftAmountShare, 52 / 77);
  assert.equal(overlap.rightAmountShare, 24 / 33);
  assert.equal(sharedMarketOverlap(left, marketActivity([])).countShare, 0);
  assert.equal(sharedMarketOverlap(marketActivity([]), marketActivity([])).countShare, null);
  assert.equal(sharedMarketOverlap(marketActivity([]), marketActivity([])).amountShare, null);
});

test("sell after the first buy is ignored when it happens only after settlement", () => {
  const info = new Map([["e", { domain: "金融", settled: true, settledAt: 500 }]]);
  const report = computeReport([
    { conditionId: "e", tokenId: "e", side: "BUY", size: 2, price: 0.4, timestamp: 100 },
    { conditionId: "e", tokenId: "e", side: "SELL", size: 2, price: 1, timestamp: 700 },
  ], info);
  assert.equal(report.holdToSettlement.qualified, 1);
  assert.equal(report.avgHoldSeconds, 600);
});
