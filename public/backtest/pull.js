const PMPull = (() => {
  const GAMMA = "https://gamma-api.polymarket.com/events";
  const HISTORY = "https://data-api.polymarket.com/v2/prices-history";
  const POLITICS = new Set(["elections", "tweets_mentions", "geopolitics", "other", "recurring"]);
  const DB_NAME = "pm-backtest-pull";
  const STORE = "markets";

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function iso(ms) {
    return new Date(ms).toISOString().replace(".000Z", "Z");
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

  function categoryOf(tags) {
    const set = new Set(tags || []);
    if (set.has("politics")) {
      if (set.has("tweets-markets") || set.has("mention-markets")) return "tweets_mentions";
      if (set.has("elections") || set.has("midterms") || set.has("global-elections")) return "elections";
      if (set.has("geopolitics")) return "geopolitics";
      if (set.has("recurring")) return "recurring";
      return "other";
    }
    if (set.has("art")) return "art";
    if (set.has("weather")) return "weather";
    if (set.has("pop-culture")) return "pop_culture";
    if (set.has("tweets-markets") || set.has("mention-markets")) return "tweets_mentions";
    if (set.has("elections") || set.has("midterms") || set.has("global-elections")) return "elections";
    if (set.has("geopolitics")) return "geopolitics";
    if (set.has("recurring")) return "recurring";
    return "other";
  }

  function tagSlug(cat) {
    if (cat === "art") return "art";
    if (cat === "weather") return "weather";
    if (cat === "pop_culture") return "pop-culture";
    return "politics";
  }

  function terminal(value) {
    return [0, 0.5, 1].some((anchor) => Math.abs(value - anchor) < 1e-6);
  }

  async function getJson(url) {
    let last;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const resp = await fetch(url);
        if (resp.status === 429 || resp.status >= 500) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        if (resp.status === 422) return null;
        if (!resp.ok) throw new Error(`接口返回 ${resp.status}`);
        return await resp.json();
      } catch (err) {
        last = err;
        await sleep(500 * (attempt + 1));
      }
    }
    throw last || new Error("请求失败");
  }

  async function getEvents(params) {
    const query = new URLSearchParams(params);
    return getJson(`${GAMMA}?${query}`);
  }

  async function shardEvents(startMs, endMs, tag, depth, onBatch) {
    const events = [];
    let offset = 0;
    let overflow = false;
    while (offset <= 2000) {
      const batch = await getEvents({
        tag_slug: tag,
        limit: "50",
        offset: String(offset),
        order: "closedTime",
        ascending: "false",
        related_tags: "false",
        closed: "true",
        end_date_min: iso(startMs),
        end_date_max: iso(endMs),
      });
      if (!batch || !batch.length) break;
      events.push(...batch);
      if (onBatch) onBatch(batch.length);
      if (batch.length < 50) break;
      offset += 50;
      if (offset > 2000) {
        overflow = true;
        break;
      }
    }
    if (!overflow) return events;
    if (endMs - startMs <= 86400000 || depth > 8) {
      throw new Error("这一段市场太多，缩短日期再试");
    }
    const mid = startMs + (endMs - startMs) / 2;
    const left = await shardEvents(startMs, mid, tag, depth + 1, onBatch);
    const right = await shardEvents(mid - 1000, endMs, tag, depth + 1, onBatch);
    return left.concat(right);
  }

  function rowsFromEvents(events, startMs, endMs) {
    const seen = new Set();
    const rows = [];
    for (const event of events) {
      const tags = (event.tags || []).map((tag) => tag.slug).filter(Boolean);
      for (const market of event.markets || []) {
        const closed = parseDt(market.closedTime || event.closedTime);
        if (closed == null || closed < startMs || closed >= endMs) continue;
        if (!market.closed && !event.closed) {
          if (!market.closedTime && market.umaResolutionStatus !== "resolved") continue;
        }
        const id = String(market.id);
        if (seen.has(id)) continue;
        seen.add(id);
        rows.push({
          id,
          question: market.question || "",
          eventTitle: event.title || "",
          eventSlug: event.slug || "",
          slug: market.slug || "",
          tags,
          outcomes: asJson(market.outcomes, []),
          payouts: asJson(market.outcomePrices, []).map(Number),
          tokens: asJson(market.clobTokenIds, []),
          closed,
          start: parseDt(market.startDate || event.startDate || market.createdAt),
          volume: Number(market.volumeNum) || 0,
          fees: market.feesEnabled ? Number((market.feeSchedule || {}).rate) || 0 : 0,
        });
      }
    }
    return rows;
  }

  function wanted(row, cat, minVolume, days) {
    const kind = categoryOf(row.tags);
    if (cat === "all" ? !POLITICS.has(kind) : kind !== cat) return false;
    if (row.volume < minVolume) return false;
    if (row.payouts.length < 2 || row.payouts.length !== row.outcomes.length || row.payouts.length !== row.tokens.length) return false;
    if (!row.payouts.every((value) => Number.isFinite(value) && terminal(value))) return false;
    if (row.start != null && row.start > row.closed - days * 86400000) return false;
    return true;
  }

  function covered(existing, days) {
    const need = Math.min(Math.max(days, 1), 14);
    if (!existing || !existing.o || !existing.o.length) return false;
    for (const leg of existing.o) {
      for (let day = 1; day <= need; day += 1) {
        const points = leg[2][String(day)];
        if (!points || !points.length) return false;
      }
    }
    return true;
  }

  async function history(token, startTs, endTs) {
    const points = new Map();
    let cursor = Math.floor(startTs);
    const stop = Math.floor(endTs);
    while (cursor < stop) {
      const next = Math.min(cursor + 14 * 86400, stop);
      let page = "";
      for (;;) {
        const query = new URLSearchParams({
          token_id: String(token),
          start: String(cursor),
          end: String(next),
        });
        if (page) query.set("cursor", page);
        const body = await getJson(`${HISTORY}?${query}`);
        for (const point of (body && body.data) || []) {
          if (point.timestamp == null || point.price == null) continue;
          points.set(Number(point.timestamp), Number(point.price));
        }
        const nextPage = body && body.pagination && body.pagination.next_cursor;
        if (!nextPage) break;
        page = nextPage;
      }
      cursor = next;
    }
    return [...points.entries()].sort((a, b) => a[0] - b[0]);
  }

  function samplesOnDay(points, closedTs, day) {
    const target = closedTs - day * 86400;
    const dayStart = target - (target % 86400);
    const dayEnd = dayStart + 86400;
    const kept = [];
    let last = null;
    for (const [tick, price] of points) {
      if (tick < dayStart || tick >= dayEnd) continue;
      if (last != null && tick - last < 1800) continue;
      kept.push([Math.round(price * 10000) / 10000, tick]);
      last = tick;
    }
    return kept;
  }

  function quoteFrom(row, seriesByToken, days) {
    const need = Math.min(Math.max(days, 1), 14);
    const closedTs = Math.floor(row.closed / 1000);
    const legs = [];
    row.outcomes.forEach((name, i) => {
      const points = seriesByToken.get(row.tokens[i]);
      if (!points) return;
      const series = {};
      for (let day = 1; day <= need; day += 1) {
        const samples = samplesOnDay(points, closedTs, day);
        if (samples.length) series[String(day)] = samples;
      }
      if (Object.keys(series).length) legs.push([name, row.payouts[i], series]);
    });
    if (!legs.length) return null;
    let url = "";
    if (row.eventSlug && row.slug) url = `https://polymarket.com/event/${row.eventSlug}/${row.slug}`;
    else if (row.eventSlug) url = `https://polymarket.com/event/${row.eventSlug}`;
    return {
      id: row.id,
      q: row.question,
      u: url,
      e: row.eventTitle,
      c: categoryOf(row.tags),
      v: Math.round(row.volume * 100) / 100,
      t: closedTs,
      f: row.fees,
      o: legs,
    };
  }

  function mergeOne(prev, incoming) {
    const legs = new Map(prev.o.map((leg) => [leg[0], leg]));
    for (const leg of incoming.o) {
      const old = legs.get(leg[0]);
      if (!old) {
        legs.set(leg[0], leg);
        continue;
      }
      legs.set(leg[0], [leg[0], leg[1], { ...old[2], ...leg[2] }]);
    }
    return { ...prev, v: incoming.v, f: incoming.f, u: incoming.u || prev.u, o: [...legs.values()] };
  }

  function mergeQuotes(base, extra) {
    const byId = new Map(base.map((market) => [String(market.id), market]));
    for (const quote of extra) {
      const prev = byId.get(String(quote.id));
      byId.set(String(quote.id), prev ? mergeOne(prev, quote) : quote);
    }
    return [...byId.values()];
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadStored() {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const req = db.transaction(STORE).objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async function saveStored(quotes) {
    if (!quotes || !quotes.length) return;
    const existing = await loadStored();
    const byId = new Map(existing.map((market) => [String(market.id), market]));
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const quote of quotes) {
        const prev = byId.get(String(quote.id));
        store.put(prev ? mergeOne(prev, quote) : quote);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  function dayKey(ts) {
    return new Date(ts * 1000).toISOString().slice(0, 10);
  }

  function filterQuotes(markets, query) {
    const rows = Array.isArray(markets) ? markets : [];
    if (!query) return rows.slice();
    const days = query.days && query.days.length ? new Set(query.days.map(String)) : null;
    return rows.filter((market) => {
      const day = dayKey(market.t);
      if (query.from && day < query.from) return false;
      if (query.to && day > query.to) return false;
      if (query.minVolume && market.v < query.minVolume) return false;
      if (query.category === "all") {
        if (!POLITICS.has(market.c)) return false;
      } else if (query.category && market.c !== query.category) {
        return false;
      }
      return true;
    }).map((market) => {
      if (!days) return market;
      return {
        ...market,
        o: (market.o || []).map((leg) => {
          const series = {};
          for (const [day, points] of Object.entries(leg[2] || {})) {
            if (days.has(day)) series[day] = points;
          }
          return [leg[0], leg[1], series];
        }),
      };
    });
  }

  function quotesSearch(query, offset, limit) {
    const params = new URLSearchParams();
    params.set("offset", String(offset));
    params.set("limit", String(limit));
    if (query && query.from) params.set("from", query.from);
    if (query && query.to) params.set("to", query.to);
    if (query && query.category) params.set("category", query.category);
    if (query && query.minVolume) params.set("minVolume", String(query.minVolume));
    if (query && query.days && query.days.length) params.set("days", query.days.join(","));
    if (query && query.afterTs != null && query.afterId) {
      params.set("afterTs", String(query.afterTs));
      params.set("afterId", String(query.afterId));
    }
    return params.toString();
  }

  async function saveQuotes(quotes) {
    if (!quotes.length) return;
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const quote of quotes) store.put(quote);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await saveRemote(quotes);
  }

  async function loadRemote(query, onProgress) {
    const markets = [];
    const filtered = Boolean(query && (query.from || query.to || query.category || query.days));
    let offset = 0;
    let limit = filtered ? 200 : 40;
    let afterTs = null;
    let afterId = "";
    let attempts = 0;
    try {
      for (;;) {
        const pageQuery = { ...(query || {}), afterTs, afterId };
        const resp = await fetch(`/api/quotes?${quotesSearch(pageQuery, offset, limit)}`);
        if (!resp.ok) {
          attempts += 1;
          if (attempts <= 4) {
            if (resp.status === 503 && limit > 5) limit = Math.max(5, Math.floor(limit / 2));
            continue;
          }
          throw new Error("读取数据库失败");
        }
        attempts = 0;
        const data = await resp.json();
        const batch = Array.isArray(data.markets) ? data.markets : [];
        markets.push(...batch);
        if (onProgress) onProgress(markets.length);
        if (data.done || batch.length < limit) break;
        if (data.nextAfterTs != null && data.nextAfterId) {
          if (String(data.nextAfterId) === String(afterId) && data.nextAfterTs === afterTs) break;
          afterTs = data.nextAfterTs;
          afterId = data.nextAfterId;
        } else {
          offset = Number.isFinite(data.nextOffset) ? data.nextOffset : offset + batch.length;
        }
        if (markets.length > 20000) break;
      }
      if (markets.length) await saveStored(markets);
      return markets;
    } catch (error) {
      if (markets.length) return markets;
      const stored = filterQuotes(await loadStored(), query);
      if (stored.length) return stored;
      throw error;
    }
  }

  let saveChain = Promise.resolve();

  async function saveRemote(markets) {
    if (!markets || !markets.length) return;
    const run = saveChain.then(async () => {
      let last;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          const resp = await fetch("/api/quotes", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ markets }),
          });
          if (resp.status === 429 || resp.status >= 500) {
            last = new Error("写入数据库失败");
            await sleep(500 * (attempt + 1));
            continue;
          }
          if (!resp.ok) throw new Error("写入数据库失败");
          return;
        } catch (err) {
          last = err;
          await sleep(500 * (attempt + 1));
        }
      }
      throw last || new Error("写入数据库失败");
    });
    saveChain = run.catch(() => {});
    return run;
  }

  async function testPull(params, report) {
    const days = Math.min(30, Math.max(1, Math.round(params.days) || 5));
    const startMs = Date.parse(`${params.from}T00:00:00Z`);
    const endMs = Date.parse(`${params.to}T00:00:00Z`) + 86400000;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error("开始日不能晚于结束日");
    }

    report({ text: "正在检查数据库", indeterminate: true });
    let healthOk = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const health = await fetch("/api/health");
        if (health.ok) {
          healthOk = true;
          break;
        }
      } catch {
        // Retry while the local server or database reconnects.
      }
      await sleep(500 * (attempt + 1));
    }
    if (!healthOk) throw new Error("数据库连不上");

    report({ text: "正在试拉市场列表", indeterminate: true, listed: 0 });
    const rows = [];
    let offset = 0;
    let listed = 0;
    while (offset < 150 && rows.length < 1) {
      const batch = await getEvents({
        tag_slug: tagSlug(params.category),
        limit: "50",
        offset: String(offset),
        order: "closedTime",
        ascending: "false",
        related_tags: "false",
        closed: "true",
        end_date_min: iso(startMs - 86400000),
        end_date_max: iso(endMs + 86400000),
      });
      if (!batch || !batch.length) break;
      listed += batch.length;
      rows.push(...rowsFromEvents(batch, startMs, endMs).filter((row) => wanted(row, params.category, params.minVolume || 0, days)));
      report({
        text: `正在试拉市场列表，已看过 ${listed.toLocaleString("zh-CN")} 个事件`,
        indeterminate: true,
        listed,
      });
      if (batch.length < 50) break;
      offset += 50;
    }
    if (!rows.length) throw new Error("这个区间没有符合条件的市场，换日期或放宽成交额再试");

    const row = rows[0];
    const token = row.tokens[0];
    if (!token) throw new Error("找到市场了，但没有价格编号");
    report({ text: `正在试拉「${row.question}」的价格`, done: 0, total: 1 });
    const span = Math.min(days, 14);
    const closedTs = Math.floor(row.closed / 1000);
    const points = await history(token, closedTs - span * 86400 - 36 * 3600, closedTs + 6 * 3600);
    if (!points.length) throw new Error("市场列表通了，但这个市场没有价格");
    report({ text: `试拉完成，「${row.question}」拿到 ${points.length.toLocaleString("zh-CN")} 个价格点`, done: 1, total: 1 });
    return {
      question: row.question,
      markets: rows.length,
      points: points.length,
    };
  }

  async function pullRange(params, report) {
    const days = Math.min(30, Math.max(1, Math.round(params.days) || 5));
    const startMs = Date.parse(`${params.from}T00:00:00Z`);
    const endMs = Date.parse(`${params.to}T00:00:00Z`) + 86400000;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error("开始日不能晚于结束日");
    }
    report({ text: "正在从 Polymarket 拉市场列表", indeterminate: true, listed: 0 });
    let listed = 0;
    const events = await shardEvents(startMs - 86400000, endMs + 86400000, tagSlug(params.category), 0, (count) => {
      listed += count;
      report({
        text: `正在拉市场列表，已拿到 ${listed.toLocaleString("zh-CN")} 个事件`,
        indeterminate: true,
        listed,
      });
    });
    const rows = rowsFromEvents(events, startMs, endMs).filter((row) => wanted(row, params.category, params.minVolume || 0, days));
    const existing = new Map((params.existing || []).map((market) => [String(market.id), market]));
    const todo = rows.filter((row) => !covered(existing.get(row.id), days));
    report({
      text: `市场 ${rows.length.toLocaleString("zh-CN")} 个，已有价格 ${rows.length - todo.length} 个，准备拉 ${todo.length.toLocaleString("zh-CN")} 个`,
      done: 0,
      total: Math.max(todo.length, 1),
    });
    const fresh = [];
    let started = 0;
    let finished = 0;
    const workers = Array.from({ length: Math.min(4, Math.max(todo.length, 1)) }, async () => {
      for (;;) {
        const index = started;
        if (index >= todo.length) return;
        started += 1;
        const row = todo[index];
        const span = Math.min(days, 14);
        const closedTs = Math.floor(row.closed / 1000);
        const fromTs = closedTs - span * 86400 - 36 * 3600;
        const toTs = closedTs + 6 * 3600;
        const seriesByToken = new Map();
        for (const token of row.tokens.slice(0, 2)) {
          if (!token) continue;
          try {
            seriesByToken.set(token, await history(token, fromTs, toTs));
          } catch {
            seriesByToken.set(token, []);
          }
        }
        const quote = quoteFrom(row, seriesByToken, days);
        if (quote) {
          fresh.push(quote);
          await saveQuotes([quote]);
        }
        finished += 1;
        report({
          text: `价格 ${finished}/${todo.length}，已写入 ${fresh.length}。刚处理「${row.question}」`,
          done: finished,
          total: todo.length,
        });
      }
    });
    if (todo.length) await Promise.all(workers);
    return fresh;
  }

  return { pullRange, testPull, loadStored, saveStored, loadRemote, saveRemote, mergeQuotes, filterQuotes };
})();
