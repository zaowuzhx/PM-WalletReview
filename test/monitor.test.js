import test from "node:test";
import assert from "node:assert/strict";
import { matchMarket, normalizeTaskInput } from "../lib/monitor-scan.js";
import { positionFromRow, resultFromRows, taskFromRow } from "../lib/monitor-pg-store.js";
import {
  markPosition,
  markPositions,
  mergePosition,
  payoutForOutcome,
  quoteFromMarket,
  settlePosition,
  summarizePositions,
} from "../lib/monitor-positions.js";

const now = Date.parse("2026-12-25T00:00:00Z");

function task(extra = {}) {
  return {
    days: 7,
    priceMin: 0.8,
    priceMax: 0.95,
    minVolume: 10000,
    category: "elections",
    ...extra,
  };
}

function event(extra = {}) {
  return {
    slug: "sample-event",
    title: "Sample",
    endDate: "2026-12-28T00:00:00Z",
    tags: [{ slug: "politics" }, { slug: "elections" }],
    ...extra,
  };
}

function market(extra = {}) {
  return {
    id: "1",
    question: "Will it happen?",
    slug: "will-it-happen",
    endDate: "2026-12-28T00:00:00Z",
    volumeNum: 20000,
    active: true,
    closed: false,
    outcomes: '["Yes","No"]',
    outcomePrices: '["0.88","0.12"]',
    ...extra,
  };
}

test("normalizeTaskInput accepts a complete task", () => {
  const fields = normalizeTaskInput({
    name: "选举高概率",
    days: 5,
    priceMin: 0.8,
    priceMax: 0.95,
    minVolume: 10000,
    category: "elections",
  });
  assert.equal(fields.name, "选举高概率");
  assert.equal(fields.enabled, true);
});

test("matchMarket keeps a market inside all four rules", () => {
  const hit = matchMarket(event(), market(), task(), now);
  assert.equal(hit.id, "1");
  assert.equal(hit.outcomes[0].matched, true);
  assert.equal(hit.outcomes[1].matched, false);
});

test("matchMarket rejects markets outside the remaining-day window", () => {
  const hit = matchMarket(
    event({ endDate: "2027-02-01T00:00:00Z" }),
    market({ endDate: "2027-02-01T00:00:00Z" }),
    task(),
    now
  );
  assert.equal(hit, null);
});

test("matchMarket rejects prices on the boundary", () => {
  const hit = matchMarket(event(), market({ outcomePrices: '["0.80","0.20"]' }), task(), now);
  assert.equal(hit, null);
});

test("adding to the same token combines cost and shares", () => {
  const first = mergePosition(null, {
    marketId: "1",
    outcome: "Yes",
    amount: 30,
    entryPrice: 0.9,
  }, now);
  const second = mergePosition(first, {
    marketId: "1",
    outcome: "Yes",
    amount: 20,
    entryPrice: 0.8,
  }, now + 1000);
  assert.equal(second.amount, 50);
  assert.equal(second.shares, 58.3333);
  assert.equal(second.status, "open");
});

test("settlement pays the winning token and records the loss on the other", () => {
  const market = {
    closed: true,
    closedTime: "2026-12-28 00:00:00+00",
    outcomes: '["Yes","No"]',
    outcomePrices: '["1","0"]',
  };
  const yes = settlePosition(mergePosition(null, {
    marketId: "1",
    outcome: "Yes",
    amount: 30,
    entryPrice: 0.9,
  }, now), market);
  const no = settlePosition(mergePosition(null, {
    marketId: "1",
    outcome: "No",
    amount: 12,
    entryPrice: 0.1,
  }, now), market);
  assert.equal(yes.status, "settled");
  assert.equal(yes.pnl, 3.33);
  assert.equal(no.pnl, -12);
  const summary = summarizePositions([yes, no]);
  assert.equal(summary.profit, 3.33);
  assert.equal(summary.loss, 12);
  assert.equal(summary.net, -8.67);
});

test("open positions mark current price, pnl and settlement date", () => {
  const position = mergePosition(null, {
    marketId: "1",
    outcome: "Yes",
    amount: 30,
    entryPrice: 0.9,
    tokenId: "yes-token",
  }, now);
  const quote = quoteFromMarket({
    endDate: "2026-12-28T12:00:00Z",
    outcomes: '["Yes","No"]',
    outcomePrices: '["0.95","0.05"]',
    clobTokenIds: '["yes-token","no-token"]',
  }, position);
  assert.equal(quote.currentPrice, 0.95);
  assert.equal(quote.endAt, Date.parse("2026-12-28T12:00:00Z"));
  const marked = markPosition(position, quote);
  assert.equal(marked.currentPrice, 0.95);
  assert.equal(marked.markPnl, 1.67);
  assert.equal(marked.endAt, Date.parse("2026-12-28T12:00:00Z"));
});

test("scan quotes fill in when the live market is missing", () => {
  const position = mergePosition(null, {
    marketId: "1",
    outcome: "Yes",
    amount: 30,
    entryPrice: 0.9,
  }, now);
  const [marked] = markPositions(
    [position],
    new Map(),
    {
      matches: [{
        id: "1",
        endAt: Date.parse("2026-12-28T00:00:00Z"),
        outcomes: [{ name: "Yes", price: 0.88 }],
      }],
    }
  );
  assert.equal(marked.currentPrice, 0.88);
  assert.equal(marked.markPnl, -0.67);
  assert.equal(marked.endAt, Date.parse("2026-12-28T00:00:00Z"));
});

test("live quotes beat the last scan when both are present", () => {
  const position = mergePosition(null, {
    marketId: "1",
    outcome: "Yes",
    amount: 30,
    entryPrice: 0.9,
  }, now);
  const [marked] = markPositions(
    [position],
    new Map([["1", {
      endDate: "2026-12-29T00:00:00Z",
      outcomes: '["Yes","No"]',
      outcomePrices: '["0.91","0.09"]',
    }]]),
    {
      matches: [{
        id: "1",
        endAt: Date.parse("2026-12-28T00:00:00Z"),
        outcomes: [{ name: "Yes", price: 0.88 }],
      }],
    }
  );
  assert.equal(marked.currentPrice, 0.91);
  assert.equal(marked.endAt, Date.parse("2026-12-29T00:00:00Z"));
});

test("unresolved and zero prices do not settle", () => {
  const open = { closed: false, outcomes: '["Yes","No"]', outcomePrices: '["0.9","0.1"]' };
  assert.equal(payoutForOutcome(open, "Yes"), null);
  const blank = {
    closed: true,
    closedTime: "2026-12-28 00:00:00+00",
    outcomes: '["Yes","No"]',
    outcomePrices: '["0","0"]',
  };
  assert.equal(payoutForOutcome(blank, "Yes"), null);
});

test("database rows map back to the monitor task and scan result", () => {
  const task = taskFromRow({
    id: "t1",
    name: "选举",
    days: "7.00",
    price_min: "0.800000",
    price_max: "0.950000",
    min_volume: "10000.00",
    category: "elections",
    enabled: true,
    created_at: "100",
    updated_at: "200",
    last_run_at: "300",
    last_error: "",
    match_count: 1,
    scanned: 160,
  });
  assert.equal(task.priceMin, 0.8);
  assert.equal(task.lastRunAt, 300);

  const result = resultFromRows(
    { ran_at: 1_000, scanned: 160, truncated: false, error: "" },
    [{
      market_id: "1",
      question: "Will it happen?",
      event_title: "Sample",
      url: "https://polymarket.com",
      category: "elections",
      volume: "20000.00",
      end_at: 1_000 + 36 * 3600000,
    }],
    [{
      market_id: "1",
      outcome_name: "Yes",
      price: "0.880000",
      token_id: "tok",
      matched: true,
    }]
  );
  assert.equal(result.matches[0].hoursLeft, 36);
  assert.equal(result.matches[0].outcomes[0].matched, true);

  const position = positionFromRow({
    id: "p1",
    market_id: "1",
    outcome: "Yes",
    token_id: "",
    question: "Will it happen?",
    event_title: "Sample",
    url: "https://polymarket.com",
    amount: "30.00",
    shares: "32.6087",
    entry_price: "0.920000",
    added_at: "100",
    updated_at: "100",
    status: "open",
    payout_price: null,
    proceeds: null,
    pnl: null,
    settled_at: null,
    winner: "",
  });
  assert.equal(position.amount, 30);
  assert.equal(position.payoutPrice, null);
});

test("matchMarket rejects low volume and other categories", () => {
  assert.equal(matchMarket(event(), market({ volumeNum: 10000 }), task(), now), null);
  assert.equal(
    matchMarket(event({ tags: [{ slug: "art" }] }), market(), task(), now),
    null
  );
});
