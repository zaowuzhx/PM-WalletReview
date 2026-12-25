const GAMMA = "https://gamma-api.polymarket.com/events";
const POLITICS = new Set(["elections", "tweets_mentions", "geopolitics", "other", "recurring"]);
const PAGE_SIZE = 100;

export const CATEGORIES = [
  { id: "all", label: "全部" },
  { id: "politics", label: "全部政治" },
  { id: "elections", label: "选举" },
  { id: "tweets_mentions", label: "推文 / 提及" },
  { id: "geopolitics", label: "地缘" },
  { id: "other", label: "其他政治" },
  { id: "recurring", label: "重复性日程" },
  { id: "art", label: "艺术" },
  { id: "weather", label: "天气" },
  { id: "pop_culture", label: "流行文化" },
  { id: "sports", label: "体育" },
  { id: "crypto", label: "加密" },
  { id: "finance", label: "金融" },
];

const CATEGORY_IDS = new Set(CATEGORIES.map((item) => item.id));

export function categoryLabel(id) {
  return CATEGORIES.find((item) => item.id === id)?.label || id;
}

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

export function categoryOf(tags) {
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
  if (set.has("sports")) return "sports";
  if (set.has("crypto")) return "crypto";
  if (set.has("finance") || set.has("economy") || set.has("business")) return "finance";
  if (set.has("tweets-markets") || set.has("mention-markets")) return "tweets_mentions";
  if (set.has("elections") || set.has("midterms") || set.has("global-elections")) return "elections";
  if (set.has("geopolitics")) return "geopolitics";
  if (set.has("recurring")) return "recurring";
  return "other";
}

function tagSlug(category) {
  if (category === "all") return "";
  if (category === "art") return "art";
  if (category === "weather") return "weather";
  if (category === "pop_culture") return "pop-culture";
  if (category === "sports") return "sports";
  if (category === "crypto") return "crypto";
  if (category === "finance") return "finance";
  return "politics";
}

function matchesCategory(tags, category) {
  if (!category || category === "all") return true;
  const set = new Set(tags || []);
  const kind = categoryOf(tags);
  if (category === "politics") return set.has("politics") || POLITICS.has(kind);
  if (category === "sports") return set.has("sports") || kind === "sports";
  if (category === "crypto") return set.has("crypto") || kind === "crypto";
  if (category === "finance") {
    return set.has("finance") || set.has("economy") || set.has("business") || kind === "finance";
  }
  return kind === category;
}

async function getJson(url) {
  let last;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const resp = await fetch(url);
      if (resp.status === 429 || resp.status >= 500) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      if (!resp.ok) throw new Error(`接口返回 ${resp.status}`);
      return await resp.json();
    } catch (error) {
      last = error;
      await sleep(400 * (attempt + 1));
    }
  }
  throw last || new Error("请求失败");
}

async function fetchEvents(params) {
  const query = new URLSearchParams(params);
  const batch = await getJson(`${GAMMA}?${query}`);
  return Array.isArray(batch) ? batch : [];
}

export function normalizeTaskInput(input) {
  const name = String(input?.name || "").trim();
  const days = Number(input?.days);
  const priceMin = Number(input?.priceMin);
  const priceMax = Number(input?.priceMax);
  const minVolume = Number(input?.minVolume);
  const category = String(input?.category || "");
  if (!name) throw new Error("请填写任务名称");
  if (!(days > 0) || days > 365) throw new Error("距离结束天数要大于 0，且不超过 365");
  if (!(priceMin >= 0) || !(priceMax <= 1) || !(priceMin < priceMax)) {
    throw new Error("价格区间要满足 0 ≤ 下限 < 上限 ≤ 1");
  }
  if (!(minVolume >= 0)) throw new Error("成交额不能小于 0");
  if (!CATEGORY_IDS.has(category)) throw new Error("请选择类别");
  return {
    name: name.slice(0, 40),
    days,
    priceMin,
    priceMax,
    minVolume,
    category,
    enabled: input?.enabled !== false,
  };
}

function marketUrl(event, market) {
  if (event?.slug && market?.slug) return `https://polymarket.com/event/${event.slug}/${market.slug}`;
  if (event?.slug) return `https://polymarket.com/event/${event.slug}`;
  return "https://polymarket.com";
}

export function matchMarket(event, market, task, now) {
  if (!market || market.closed || market.active === false) return null;
  const endAt = parseDt(market.endDate || event.endDate);
  if (endAt == null) return null;
  const remainMs = endAt - now;
  if (!(remainMs > 0) || !(remainMs < task.days * 86400000)) return null;

  const volume = Number(market.volumeNum ?? market.volume) || 0;
  if (!(volume > task.minVolume)) return null;

  const tags = (event.tags || []).map((tag) => tag.slug).filter(Boolean);
  if (!matchesCategory(tags, task.category)) return null;

  const names = asJson(market.outcomes, []);
  const prices = asJson(market.outcomePrices, []).map(Number);
  const tokens = asJson(market.clobTokenIds, []);
  if (!names.length || names.length !== prices.length) return null;

  const outcomes = names.map((name, index) => {
    const price = prices[index];
    return {
      name: String(name || `结果${index + 1}`),
      price,
      tokenId: tokens[index] ? String(tokens[index]) : "",
      matched: Number.isFinite(price) && price > task.priceMin && price < task.priceMax,
    };
  });
  if (!outcomes.some((item) => item.matched)) return null;

  return {
    id: String(market.id),
    question: market.question || event.title || "",
    eventTitle: event.title || "",
    url: marketUrl(event, market),
    category: categoryOf(tags),
    volume: Math.round(volume * 100) / 100,
    endAt,
    hoursLeft: Math.round((remainMs / 3600000) * 10) / 10,
    outcomes,
  };
}

export async function scanMarkets(task, now = Date.now()) {
  const matches = [];
  const seen = new Set();
  let scanned = 0;
  let offset = 0;
  const tag = tagSlug(task.category);
  const endMin = iso(now);
  const endMax = iso(now + task.days * 86400000);

  for (;;) {
    const params = {
      limit: String(PAGE_SIZE),
      offset: String(offset),
      active: "true",
      closed: "false",
      end_date_min: endMin,
      end_date_max: endMax,
      order: "endDate",
      ascending: "true",
    };
    if (tag) params.tag_slug = tag;
    const events = await fetchEvents(params);
    if (!events.length) break;

    let added = 0;
    for (const event of events) {
      for (const market of event.markets || []) {
        const id = String(market.id || "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        scanned += 1;
        added += 1;
        const hit = matchMarket(event, market, task, now);
        if (hit) matches.push(hit);
      }
    }
    if (!added) break;

    if (events.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  matches.sort((a, b) => a.endAt - b.endAt || b.volume - a.volume);
  return {
    scanned,
    truncated: false,
    matches,
  };
}
