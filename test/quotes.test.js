import test from "node:test";
import assert from "node:assert/strict";
import { buildMarketPageQuery, buildPriceQuery, parseQuoteQuery } from "../lib/quotes-query.js";

test("parseQuoteQuery reads date, category, volume and days", () => {
  const query = parseQuoteQuery(new URLSearchParams({
    offset: "40",
    limit: "80",
    from: "2025-10-01",
    to: "2025-10-31",
    category: "all",
    minVolume: "10000",
    days: "5,10,5,99",
  }));
  assert.equal(query.offset, 40);
  assert.equal(query.limit, 80);
  assert.equal(query.fromTs, Date.parse("2025-10-01T00:00:00Z") / 1000);
  assert.equal(query.toTs, Date.parse("2025-10-31T00:00:00Z") / 1000 + 86400 - 1);
  assert.deepEqual(query.categories, ["elections", "tweets_mentions", "geopolitics", "other", "recurring"]);
  assert.equal(query.minVolume, 10000);
  assert.deepEqual(query.days, [5, 10]);
});

test("parseQuoteQuery ignores invalid filters", () => {
  const query = parseQuoteQuery(new URLSearchParams({
    from: "yesterday",
    category: "sports",
    minVolume: "0",
    days: "0,abc",
  }));
  assert.equal(query.fromTs, undefined);
  assert.equal(query.categories, undefined);
  assert.equal(query.minVolume, undefined);
  assert.equal(query.days, undefined);
});

test("buildMarketPageQuery adds only requested filters", () => {
  const built = buildMarketPageQuery({
    offset: 0,
    limit: 40,
    fromTs: 1,
    toTs: 2,
    categories: ["elections"],
    minVolume: 10000,
  });
  assert.match(built.sql, /closed_ts >= \$1/);
  assert.match(built.sql, /closed_ts <= \$2/);
  assert.match(built.sql, /category = any\(\$3::text\[\]\)/);
  assert.match(built.sql, /volume >= \$4/);
  assert.deepEqual(built.params, [1, 2, ["elections"], 10000, 40, 0]);
});

test("buildMarketPageQuery uses keyset pagination after the first page", () => {
  const built = buildMarketPageQuery({
    offset: 200,
    limit: 200,
    fromTs: 1,
    afterTs: 10,
    afterId: "m9",
  });
  assert.match(built.sql, /closed_ts > \$2 or \(closed_ts = \$2 and id > \$3\)/);
  assert.doesNotMatch(built.sql, /offset/i);
  assert.deepEqual(built.params, [1, 10, "m9", 200]);
});

test("buildPriceQuery can keep only needed days", () => {
  const built = buildPriceQuery(["m1"], [5, 10]);
  assert.match(built.sql, /days_before = any\(\$2::smallint\[\]\)/);
  assert.deepEqual(built.params, [["m1"], [5, 10]]);
});
