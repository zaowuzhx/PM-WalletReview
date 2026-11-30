import test from "node:test";
import assert from "node:assert/strict";
import { computeReport } from "../public/metrics.js";
import { simulateCopies, summarizeCopies } from "../public/slippage.js";

function copyOf(trades, prints) {
  const results = simulateCopies(trades, prints);
  return trades.map((trade, index) => ({ ...trade, copy: results[index] }));
}

test("a buy copy spends the same dollars on later same-side prints", () => {
  const [trade] = copyOf(
    [{ tokenId: "yes", side: "BUY", price: 0.4, size: 100, timestamp: 1000, covered: true }],
    [
      { tokenId: "yes", side: "BUY", price: 0.42, size: 50, timestamp: 1006 },
      { tokenId: "yes", side: "BUY", price: 0.5, size: 100, timestamp: 1010 },
      { tokenId: "yes", side: "SELL", price: 0.41, size: 100, timestamp: 1008 },
      { tokenId: "no", side: "BUY", price: 0.42, size: 100, timestamp: 1007 },
    ],
  );
  assert.equal(trade.copy.status, "filled");
  assert.ok(Math.abs(trade.copy.filledUsdc - 40) < 1e-8);
  assert.ok(Math.abs(trade.copy.slippage - (40 / 88 - 0.4)) < 1e-8);
  assert.ok(Math.abs(trade.copy.slippageRate - trade.copy.slippage / 0.4) < 1e-8);
});

test("prints at the delay boundary and outside the minute are not used", () => {
  const [copy] = simulateCopies(
    [{ tokenId: "yes", side: "BUY", price: 0.4, size: 10, timestamp: 1000, covered: true }],
    [
      { tokenId: "yes", side: "BUY", price: 0.9, size: 100, timestamp: 1005 },
      { tokenId: "yes", side: "BUY", price: 0.45, size: 100, timestamp: 1006 },
      { tokenId: "yes", side: "BUY", price: 0.8, size: 100, timestamp: 1066 },
    ],
  );
  assert.equal(copy.status, "filled");
  assert.ok(Math.abs(copy.slippage - 0.05) < 1e-8);
});

test("the last second of the window still fills", () => {
  const [copy] = simulateCopies(
    [{ tokenId: "yes", side: "SELL", price: 0.4, size: 100, timestamp: 1000, covered: true }],
    [{ tokenId: "yes", side: "SELL", price: 0.3, size: 200, timestamp: 1035 }],
  );
  assert.equal(copy.status, "filled");
  assert.ok(Math.abs(copy.slippage - 0.1) < 1e-8);
  assert.ok(Math.abs(copy.slippageRate - 0.25) < 1e-8);
  assert.ok(Math.abs(copy.cost - (40 * 0.1) / 0.3) < 1e-8);
  const [late] = simulateCopies(
    [{ tokenId: "yes", side: "SELL", price: 0.4, size: 100, timestamp: 1000, covered: true }],
    [{ tokenId: "yes", side: "SELL", price: 0.3, size: 200, timestamp: 1036 }],
  );
  assert.equal(late.status, "miss");
});

test("a short window is a miss or a partial and does not invent a price", () => {
  const trades = copyOf(
    [
      { tokenId: "yes", side: "BUY", price: 0.4, size: 100, timestamp: 1000, covered: true },
      { tokenId: "yes", side: "BUY", price: 0.4, size: 100, timestamp: 1100, covered: true },
    ],
    [{ tokenId: "yes", side: "BUY", price: 0.5, size: 20, timestamp: 1110 }],
  );
  assert.equal(trades[0].copy.status, "miss");
  assert.equal(trades[0].copy.slippage, null);
  assert.equal(trades[1].copy.status, "partial");
  assert.ok(Math.abs(trades[1].copy.filledUsdc - 10) < 1e-8);
});

test("an earlier copy uses the print, so the later copy cannot reuse it", () => {
  const trades = copyOf(
    [
      { tokenId: "yes", side: "BUY", price: 0.4, size: 100, timestamp: 1000, covered: true },
      { tokenId: "yes", side: "BUY", price: 0.4, size: 100, timestamp: 1001, covered: true },
    ],
    [{ tokenId: "yes", side: "BUY", price: 0.5, size: 100, timestamp: 1010 }],
  );
  assert.equal(trades[0].copy.status, "filled");
  assert.ok(Math.abs(trades[0].copy.slippage - 0.1) < 1e-8);
  assert.equal(trades[1].copy.status, "partial");
  assert.ok(Math.abs(trades[1].copy.filledUsdc - 10) < 1e-8);
});

test("the same second keeps the older fill ahead of the newer one", () => {
  const trades = copyOf(
    [
      { tokenId: "yes", side: "BUY", price: 0.4, size: 80, timestamp: 1000, covered: true },
      { tokenId: "yes", side: "BUY", price: 0.4, size: 80, timestamp: 1000, covered: true },
    ],
    [{ tokenId: "yes", side: "BUY", price: 0.5, size: 100, timestamp: 1010 }],
  );
  assert.equal(trades[1].copy.status, "filled");
  assert.equal(trades[0].copy.status, "partial");
});

test("an unread trade does not consume the book", () => {
  const trades = copyOf(
    [
      { tokenId: "yes", side: "BUY", price: 0.4, size: 50, timestamp: 1000, covered: false },
      { tokenId: "yes", side: "BUY", price: 0.4, size: 50, timestamp: 1001, covered: true },
    ],
    [{ tokenId: "yes", side: "BUY", price: 0.44, size: 200, timestamp: 1010 }],
  );
  assert.equal(trades[0].copy.status, "unread");
  assert.equal(trades[0].copy.slippage, null);
  assert.equal(trades[1].copy.status, "filled");
});

test("summary percentiles use only fully filled copies", () => {
  const summary = summarizeCopies([
    { copy: { status: "filled", side: "BUY", notional: 10, slippage: 0, slippageRate: 0, cost: 0 } },
    { copy: { status: "filled", side: "BUY", notional: 10, slippage: 10, slippageRate: 0.1, cost: 1 } },
    { copy: { status: "filled", side: "SELL", notional: 10, slippage: 20, slippageRate: 0.2, cost: 2 } },
    { copy: { status: "filled", side: "SELL", notional: 30, slippage: 30, slippageRate: 0.3, cost: 3 } },
    { copy: { status: "partial", side: "BUY", notional: 99, filledUsdc: 5, slippage: 1, cost: 1 } },
    { copy: { status: "miss", side: "BUY", notional: 4, slippage: null, cost: 0 } },
    { copy: { status: "skip" } },
  ]);
  assert.equal(summary.filled, 4);
  assert.ok(Math.abs(summary.median - 15) < 1e-9);
  assert.ok(Math.abs(summary.p75 - 22.5) < 1e-9);
  assert.ok(Math.abs(summary.p90 - 27) < 1e-9);
  assert.equal(summary.weighted, (0 * 10 + 10 * 10 + 20 * 10 + 30 * 30) / 60);
  assert.ok(Math.abs(summary.medianRate - 0.15) < 1e-9);
  assert.ok(Math.abs(summary.p75Rate - 0.225) < 1e-9);
  assert.ok(Math.abs(summary.p90Rate - 0.27) < 1e-9);
  assert.ok(Math.abs(summary.weightedRate - 0.2) < 1e-9);
  assert.ok(Math.abs(summary.buyMedianRate - 0.05) < 1e-9);
  assert.equal(summary.buyMedian, 5);
  assert.equal(summary.sellCount, 2);
  assert.equal(summary.partial, 1);
  assert.equal(summary.partialFilledUsdc, 5);
  assert.equal(summary.miss, 1);
  assert.equal(summary.attempted, 6);
});

test("the report summarizes the copies attached to the visible trades", () => {
  const report = computeReport([
    {
      conditionId: "a",
      side: "BUY",
      price: 0.4,
      size: 10,
      timestamp: 1,
      copy: { status: "filled", side: "BUY", notional: 4, filledUsdc: 4, slippage: 0.02, cost: 0.2 },
    },
  ], new Map());
  assert.equal(report.copy.filled, 1);
  assert.equal(report.copy.median, 0.02);
  assert.equal(report.copy.cost, 0.2);
});
