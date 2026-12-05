import { loadReport } from "./api.js";
import { buySizeThreshold, combinePriceBuckets, computeReport, copyCapitalUsage, marketActivity, marketDomain, parseAddress, sharedMarketOverlap, tradesAboveNotional, tradesWithinDays } from "./metrics.js";
import { COPY_DELAY_SECONDS, COPY_WINDOW_SECONDS } from "./slippage.js";

const form = document.querySelector("#search");
const input = document.querySelector("#address");
const submit = document.querySelector("#submit");
const cancel = document.querySelector("#cancel");
const statusBox = document.querySelector("#status");
const report = document.querySelector("#report");
const example = document.querySelector("#example");
const lede = document.querySelector(".lede");
const modeSingle = document.querySelector("#mode-single");
const modeCompare = document.querySelector("#mode-compare");
const compareForm = document.querySelector("#compare");
const compareSlots = document.querySelector("#compare-slots");
const compareAdd = document.querySelector("#compare-add");
const compareSubmit = document.querySelector("#compare-submit");
const compareCancel = document.querySelector("#compare-cancel");
const compareExample = document.querySelector("#compare-example");
const compareReport = document.querySelector("#compare-report");

const EXAMPLE_ADDRESS = "0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748";
const SINGLE_LEDE = lede.textContent;
const COMPARE_LEDE = "输入 2 到 4 个 Polymarket 地址，并排比较成交、持仓、盈亏、共同市场、领域、价格分布、金额分布和跟单滑点。每个地址仍只统计最近 5,000 笔。";
const COMPARE_MAX = 4;
const COMPARE_TONES = ["#1f6a45", "#9d342c", "#8a5a12", "#2c4c7a"];

let controller = null;
let mode = "single";
let currentData = null;
let fullStats = null;
let selectedDomains = [];
let selectedPriceIndexes = [];
let copyRatioInput = "";
let copySkipInput = "";
let priceBucketStats = null;
let minNotional = null;
let maxNotional = null;
let windowDays = null;
let compareLoaded = [];
let compareDomains = [];
let compareMin = null;
let compareMax = null;
let compareDays = null;
let compareDomainNames = [];
let compareSlotsReady = false;
const TIME_WINDOWS = [30, 60, 90, 180];
let currentCategories = [];
let currentWinners = [];
let currentVolume = [];

const PAGE_SIZE = 20;

const grouped = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shares = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const priceDigits = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 3, maximumFractionDigits: 4 });
const avgCostDigits = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = { format: (value) => `$${grouped.format(value)}` };
const wholeMoney = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const moneyWhole = { format: (value) => `$${wholeMoney.format(Math.round(value))}` };
const price = { format: (value) => `$${priceDigits.format(value)}` };
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const edgeDigits = new Intl.NumberFormat("zh-CN", {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
  signDisplay: "exceptZero",
});
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dayClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const ratioFormat = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatRatio(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return ratioFormat.format(value);
}

function signedMoney(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.005) return money.format(0);
  return `${value > 0 ? "+" : "−"}${money.format(Math.abs(value))}`;
}

function pnlClass(value) {
  if (value == null || !Number.isFinite(value) || Math.abs(value) < 0.005) return "";
  return value > 0 ? "pos" : "neg";
}

function elapsedDays(epochSeconds) {
  if (epochSeconds == null) return null;
  return Math.max(0, Math.floor((Date.now() / 1000 - epochSeconds) / 86400));
}

function formatHoldDays(days) {
  if (days == null || !Number.isFinite(days)) return "—";
  if (days < 0.05) return formatDuration(days * 86400);
  return `${new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(days)} 天`;
}

function formatDuration(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days} 天 ${hours} 小时` : `${days} 天`;
  if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  if (minutes > 0) return `${minutes} 分`;
  return `${total} 秒`;
}

function setBusy(busy) {
  submit.disabled = busy;
  input.disabled = busy;
  cancel.hidden = !busy;
  compareSubmit.disabled = busy;
  compareCancel.hidden = !busy;
  compareAdd.disabled = busy;
  compareExample.disabled = busy;
  modeSingle.disabled = busy;
  modeCompare.disabled = busy;
  compareSlots.querySelectorAll("input, button").forEach((node) => {
    node.disabled = busy;
  });
}

function stopLoading() {
  const running = controller;
  controller = null;
  running?.abort();
  setBusy(false);
}

function showStatus(message, isError = false) {
  statusBox.hidden = !message;
  statusBox.textContent = message || "";
  statusBox.classList.toggle("error", isError);
}

function marketHref(trade) {
  const eventSlug = String(trade.eventSlug || "");
  const slug = String(trade.slug || "");
  if (/^[a-z0-9-]+$/i.test(eventSlug)) return `https://polymarket.com/event/${eventSlug}`;
  if (/^[a-z0-9-]+$/i.test(slug)) return `https://polymarket.com/market/${slug}`;
  return "";
}

function formatAvgCost(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${avgCostDigits.format(value)}`;
}

function formatMarketPnl(entry) {
  if (entry?.pnl != null && Number.isFinite(entry.pnl)) return signedMoney(entry.pnl);
  return "—";
}

function marketInfoFor(conditionId) {
  const info = currentData?.marketInfo;
  if (!info) return null;
  if (typeof info.get === "function") return info.get(conditionId) || null;
  return info[conditionId] || null;
}

function formatSettledAt(conditionId) {
  const info = marketInfoFor(conditionId);
  const settledAt = Number(info?.settledAt);
  if (!info?.settled || !(settledAt > 0)) return "—";
  return dayClock.format(settledAt * 1000);
}

function formatBuyAmount(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return money.format(value);
}

function formatReturn(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 0.0005) return percent.format(0);
  const text = percent.format(Math.abs(value));
  return value > 0 ? `+${text}` : `−${text}`;
}

function formatAnnualized(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value > 100) return ">10000%";
  return formatReturn(value);
}

function formatHoldSpan(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  return formatHoldDays(seconds / 86400);
}

function marketPnlClass(entry) {
  if (entry?.pnl == null || !Number.isFinite(entry.pnl)) return "";
  return pnlClass(entry.pnl);
}

function renderTradeRow(trade, hideMarket = false) {
  const href = marketHref(trade);
  const title = escapeHtml(trade.title || "未命名市场");
  const market = href
    ? `<a href="${href}" target="_blank" rel="noreferrer">${title}</a>`
    : title;
  const sideClass = trade.side === "SELL" ? "sell" : "buy";
  const sideText = trade.side === "SELL" ? "卖出" : "买入";
  return `
    <tr>
      <td class="time">${clock.format(trade.timestamp * 1000)}</td>
      <td class="side ${sideClass}">${sideText}</td>
      ${hideMarket ? "" : `<td class="market">${market}</td>`}
      <td>${escapeHtml(trade.outcome || "—")}</td>
      <td>${escapeHtml(trade.result || "")}</td>
      <td class="figure">${price.format(trade.price)}</td>
      <td class="figure">${shares.format(trade.size)}</td>
      <td class="figure">${money.format(trade.price * trade.size)}</td>
    </tr>
  `;
}

function tradeTable(rows, hideMarket = false) {
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>时间</th>
            <th>方向</th>
            ${hideMarket ? "" : "<th>市场</th>"}
            <th>买入代币</th>
            <th>市场结果</th>
            <th class="figure">价格</th>
            <th class="figure">份额</th>
            <th class="figure">金额</th>
          </tr>
        </thead>
        <tbody>${rows.map((trade) => renderTradeRow(trade, hideMarket)).join("")}</tbody>
      </table>
    </div>
  `;
}

function renderPager(attribute, page, pages, total, unit) {
  if (pages <= 1) return `<p class="pager-meta">共 ${total.toLocaleString("zh-CN")} ${unit}</p>`;
  return `
    <button type="button" ${attribute}="${page - 1}" ${page === 0 ? "disabled" : ""}>上一页</button>
    <span>第 ${page + 1} / ${pages} 页</span>
    <button type="button" ${attribute}="${page + 1}" ${page >= pages - 1 ? "disabled" : ""}>下一页</button>
    <span class="pager-meta">共 ${total.toLocaleString("zh-CN")} ${unit}</span>
  `;
}

function pageSlice(items, page) {
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safe = Math.min(Math.max(page, 0), pages - 1);
  return { pages, safe, slice: items.slice(safe * PAGE_SIZE, safe * PAGE_SIZE + PAGE_SIZE) };
}

function marketsOf(category) {
  const groupedMarkets = new Map();
  for (const trade of category.trades) {
    let market = groupedMarkets.get(trade.conditionId);
    if (!market) {
      market = {
        conditionId: trade.conditionId,
        title: trade.title,
        slug: trade.slug,
        eventSlug: trade.eventSlug,
        result: trade.result || "",
        trades: [],
      };
      groupedMarkets.set(trade.conditionId, market);
    }
    if (!market.title && trade.title) market.title = trade.title;
    if (!market.result && trade.result) market.result = trade.result;
    market.trades.push(trade);
  }
  return [...groupedMarkets.values()].sort((a, b) => b.trades.length - a.trades.length || a.title.localeCompare(b.title, "zh-CN"));
}

function renderTimeView(category, page) {
  const { pages, safe, slice } = pageSlice(category.trades, page);
  return `${tradeTable(slice)}<div class="pager">${renderPager("data-time-page", safe, pages, category.trades.length, "笔")}</div>`;
}

function weightedFillPrice(trades, side) {
  let shares = 0;
  let notional = 0;
  for (const trade of trades) {
    if (String(trade.side || "").toUpperCase() !== side) continue;
    const size = Number(trade.size);
    const px = Number(trade.price);
    if (!(size > 0) || !Number.isFinite(px)) continue;
    shares += size;
    notional += px * size;
  }
  return shares > 0 ? notional / shares : null;
}

function renderMarketList(category, page, openId, tradePage) {
  const markets = marketsOf(category);
  const { pages, safe, slice } = pageSlice(markets, page);
  const rows = slice.map((market) => {
    const href = marketHref(market);
    const title = escapeHtml(market.title || "未命名市场");
    const name = href ? `<a href="${href}" target="_blank" rel="noreferrer">${title}</a>` : title;
    const open = Boolean(openId) && openId === market.conditionId;
    const id = escapeHtml(market.conditionId);
    const buyCount = market.trades.filter((trade) => String(trade.side || "").toUpperCase() !== "SELL").length;
    const sellCount = market.trades.length - buyCount;
    const stats = category.pnlByMarket?.get(market.conditionId);
    const summary = `
      <tr>
        <td class="market">${name}</td>
        <td class="figure">${market.trades.length.toLocaleString("zh-CN")}</td>
        <td class="figure">${buyCount.toLocaleString("zh-CN")}</td>
        <td class="figure">${sellCount.toLocaleString("zh-CN")}</td>
        <td class="figure">${formatAvgCost(weightedFillPrice(market.trades, "BUY"))}</td>
        <td class="figure">${formatAvgCost(weightedFillPrice(market.trades, "SELL"))}</td>
        <td>${escapeHtml(market.result || "")}</td>
        <td class="time">${formatSettledAt(market.conditionId)}</td>
        <td class="figure ${marketPnlClass(stats)}">${formatMarketPnl(stats)}</td>
        <td class="figure">${formatBuyAmount(stats?.buyCost)}</td>
        <td class="figure ${marketPnlClass({ pnl: stats?.returnRate })}">${formatReturn(stats?.returnRate)}</td>
        <td class="figure ${marketPnlClass({ pnl: stats?.annualized })}">${formatAnnualized(stats?.annualized)}</td>
        <td class="figure">${formatHoldSpan(stats?.holdSeconds)}</td>
        <td class="action"><button type="button" data-open-market="${id}" aria-expanded="${open ? "true" : "false"}">${open ? "收起" : "查看成交"}</button></td>
      </tr>
    `;
    if (!open) return summary;
    const { pages: tradePages, safe: tradeSafe, slice: trades } = pageSlice(market.trades, tradePage);
    return `
      ${summary}
      <tr class="market-trades">
        <td colspan="14">
          ${tradeTable(trades)}
          <div class="pager">${renderPager("data-trade-page", tradeSafe, tradePages, market.trades.length, "笔")}</div>
        </td>
      </tr>
    `;
  }).join("");
  return `
    <div class="table-wrap">
      <table class="market-list">
        <thead>
          <tr>
            <th>市场</th>
            <th class="figure">成交<br>笔数</th>
            <th class="figure">买入<br>次数</th>
            <th class="figure">卖出<br>次数</th>
            <th class="figure">加权<br>买入成本</th>
            <th class="figure">加权<br>卖出成本</th>
            <th>市场<br>结果</th>
            <th>结算日</th>
            <th class="figure">盈亏</th>
            <th class="figure">累计<br>买入金额</th>
            <th class="figure">收益率</th>
            <th class="figure">年化<br>收益率</th>
            <th class="figure">持仓<br>时间</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="pager">${renderPager("data-market-page", safe, pages, markets.length, "个市场")}</div>
  `;
}

function paintDetail(details, options = {}) {
  const category = currentCategories.find((item) => item.name === details.dataset.domainPanel);
  const body = details.querySelector(".detail-body");
  if (!category || !body) return;
  const view = details.dataset.mode || "time";
  details.querySelectorAll("[data-view]").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === view);
  });
  if (view === "market") {
    body.innerHTML = renderMarketList(
      category,
      Number(details.dataset.marketIndex || 0),
      details.dataset.openId || "",
      Number(details.dataset.tradeIndex || 0),
    );
  } else {
    body.innerHTML = renderTimeView(category, Number(details.dataset.timeIndex || 0));
  }
  if (options.scroll) details.querySelector(".views")?.scrollIntoView({ block: "start" });
}

function tradesByCondition() {
  const groupedTrades = new Map();
  for (const category of currentCategories) {
    for (const trade of category.trades) {
      let list = groupedTrades.get(trade.conditionId);
      if (!list) {
        list = [];
        groupedTrades.set(trade.conditionId, list);
      }
      list.push(trade);
    }
  }
  return groupedTrades;
}

function renderRankRows(markets, openId, tradePage, kind) {
  const valueLabel = kind === "volume" ? "成交金额" : "盈利";
  const shareLabel = kind === "volume" ? "占全部成交" : "占全部盈利";
  return markets.map((market) => {
    const href = marketHref(market);
    const title = escapeHtml(market.title || "未命名市场");
    const name = href ? `<a href="${href}" target="_blank" rel="noreferrer">${title}</a>` : title;
    const id = escapeHtml(market.conditionId);
    const open = Boolean(openId) && openId === market.conditionId;
    const value = kind === "volume" ? money.format(market.notional) : signedMoney(market.pnl);
    const valueClass = kind === "volume" ? "" : pnlClass(market.pnl);
    const profitCell = kind === "volume"
      ? `<td class="figure ${pnlClass(market.pnl)}" data-label="盈利">${market.pnl == null ? "未结束" : signedMoney(market.pnl)}</td>`
      : "";
    const summary = `
      <tr>
        <td class="market" data-label="市场">${name}</td>
        <td data-label="领域">${escapeHtml(market.domain || "")}</td>
        <td class="figure ${valueClass}" data-label="${valueLabel}">${value}</td>
        <td class="figure" data-label="${shareLabel}">${percent.format(market.share)}</td>
        ${profitCell}
        <td class="figure" data-label="平均买入成本">${formatAvgCost(market.avgBuyCost)}</td>
        <td class="figure" data-label="平均持仓天数">${formatHoldDays(market.avgHoldDays)}</td>
        <td class="action"><button type="button" data-open-rank="${id}" aria-expanded="${open ? "true" : "false"}">${open ? "收起" : "查看成交"}</button></td>
      </tr>
    `;
    if (!open) return summary;
    const { pages, safe, slice } = pageSlice(market.trades, tradePage);
    return `
      ${summary}
      <tr class="market-trades">
        <td colspan="${kind === "volume" ? 8 : 7}">
          ${tradeTable(slice, true)}
          <div class="pager">${renderPager("data-rank-page", safe, pages, market.trades.length, "笔")}</div>
        </td>
      </tr>
    `;
  }).join("");
}

function paintRank(panel) {
  const body = panel?.querySelector("tbody");
  if (!panel || !body) return;
  const markets = panel.dataset.rank === "volume" ? currentVolume : currentWinners;
  body.innerHTML = renderRankRows(markets, panel.dataset.openId || "", Number(panel.dataset.tradeIndex || 0), panel.dataset.rank);
}

function domainLabel(name) {
  return name || "无领域";
}

function tradeWindow(trades) {
  let from = null;
  let to = null;
  for (const trade of trades) {
    const time = Number(trade.timestamp);
    if (!Number.isFinite(time)) continue;
    if (from == null || time < from) from = time;
    if (to == null || time > to) to = time;
  }
  return { from, to, tradeCount: trades.length };
}

function scopedTrades(data, domains, days, minimum, maximum) {
  const universe = tradesAboveNotional(tradesWithinDays(data.trades, days), minimum, maximum);
  if (!domains.length) return universe;
  const chosen = new Set(domains);
  return universe.filter((trade) => chosen.has(marketDomain(data.marketInfo, trade.conditionId)));
}

function scopedView(data, baseStats, domains, days, minimum, maximum) {
  const universe = tradesAboveNotional(tradesWithinDays(data.trades, days), minimum, maximum);
  const filtered = minimum != null || maximum != null || days > 0;
  const full = filtered ? computeReport(universe, data.marketInfo) : baseStats;
  if (!domains.length) {
    if (!filtered) {
      return {
        stats: baseStats,
        full,
        tradeCount: data.tradeCount,
        from: data.from,
        to: data.to,
      };
    }
    return { stats: full, full, ...tradeWindow(universe) };
  }
  const trades = scopedTrades(data, domains, days, minimum, maximum);
  return { stats: computeReport(trades, data.marketInfo), full, ...tradeWindow(trades) };
}

function viewFor(domains) {
  return scopedView(currentData, fullStats, domains, windowDays, minNotional, maxNotional);
}

function amountActive() {
  return minNotional != null || maxNotional != null;
}

function amountPhraseFor(minimum, maximum) {
  if (minimum != null && maximum != null) return `单笔买入 ${money.format(minimum)}–${money.format(maximum)}`;
  if (minimum != null) return `单笔买入大于 ${money.format(minimum)}`;
  if (maximum != null) return `单笔买入小于 ${money.format(maximum)}`;
  return "";
}

function amountPhrase() {
  return amountPhraseFor(minNotional, maxNotional);
}

function filterHelp(data) {
  const parts = [];
  if (windowDays > 0) {
    parts.push(`当前只统计最近 ${windowDays} 天内的成交。`);
    const cutoff = Date.now() / 1000 - windowDays * 86400;
    if (data.hasMore && data.from != null && data.from > cutoff) {
      parts.push(`已加载的成交最早只到 ${clock.format(data.from * 1000)}，没有覆盖完整的 ${windowDays} 天。`);
    }
  }
  if (minNotional != null && maxNotional != null && minNotional >= maxNotional) {
    parts.push("左边的数需要小于右边，当前没有成交同时满足这两个条件。");
  } else if (amountActive()) {
    parts.push(`只保留${amountPhrase()} 的成交。卖出不计入，等于边界不算。`);
  } else if (!(windowDays > 0)) {
    parts.push("只填左边表示大于该金额，只填右边表示小于该金额，两个都填表示介于两者之间。等于边界不算，卖出不计入。");
  }
  return parts.join("");
}

function readBound(root, selector) {
  const raw = String(root.querySelector(selector)?.value ?? "").trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return undefined;
  return value;
}

function applyMinNotional() {
  const nextMin = readBound(report, "[data-min-notional]");
  const nextMax = readBound(report, "[data-max-notional]");
  if (nextMin === undefined || nextMax === undefined) return;
  minNotional = nextMin;
  maxNotional = nextMax;
  showView(false);
}

function showView(scroll) {
  if (!currentData || !fullStats) return;
  const savedY = window.scrollY;
  let view = viewFor(selectedDomains);
  const available = new Set(view.full.categories.map((item) => item.name));
  const kept = selectedDomains.filter((name) => available.has(name));
  if (kept.length !== selectedDomains.length) {
    selectedDomains = kept;
    view = viewFor(selectedDomains);
  }
  render(currentData, view.full, view, selectedDomains, scroll);
  if (!scroll) window.scrollTo(0, savedY);
}

function renderPerformance(data, stats, domain) {
  const perf = stats.performance;
  const scoped = domain.length > 0;
  const registeredDays = elapsedDays(data.createdAt);
  const firstAge = perf.firstTradeAt == null ? null : Math.max(0, Date.now() / 1000 - perf.firstTradeAt);
  const trades = tradesByCondition();
  const withTrades = (market) => ({
    ...market,
    trades: trades.get(market.conditionId) || [],
  });
  currentWinners = perf.topWinners.map(withTrades);
  currentVolume = perf.topVolume.map(withTrades);
  const winnerPnl = currentWinners.reduce((sum, market) => sum + market.pnl, 0);
  const winnerShare = perf.grossProfit > 1e-8 ? winnerPnl / perf.grossProfit : 0;
  const volumeNotional = currentVolume.reduce((sum, market) => sum + market.notional, 0);
  const volumeShare = currentVolume.reduce((sum, market) => sum + market.share, 0);
  return `
    <section class="metrics" id="performance">
      <article class="panel">
        <header>
          <h3>账户与活跃</h3>
          <p>${scoped
            ? `注册日期来自整个账户，不随领域变化。活跃按北京时间，只统计所选领域${data.hasMore ? "，并且只在最近 5,000 笔之内" : ""}。`
            : `注册日期来自账户资料。活跃按北京时间，当天至少有一笔买入或卖出。${data.hasMore ? "活跃天数和首次成交只统计最近 5,000 笔。" : ""}`}${windowDays > 0 ? `活跃和首次成交只看最近 ${windowDays} 天。` : ""}${amountActive() ? `活跃和首次成交只看${amountPhrase()} 的成交。` : ""}</p>
        </header>
        <div class="split three">
          <div>
            <span class="label">注册日期</span>
            <strong class="num date">${data.createdAt ? dayClock.format(data.createdAt * 1000) : "—"}</strong>
            <p class="muted">${registeredDays == null ? "没有查到注册日期" : `距今 ${registeredDays.toLocaleString("zh-CN")} 天`}</p>
          </div>
          <div>
            <span class="label">活跃天数</span>
            <strong class="num hero">${perf.activeDays.toLocaleString("zh-CN")}</strong>
            <p class="muted">天</p>
          </div>
          <div>
            <span class="label">首次成交距今</span>
            <strong class="num date">${formatDuration(firstAge)}</strong>
            <p class="muted">${windowDays > 0
              ? `最近 ${windowDays} 天里${scoped ? "，所选领域" : ""}最早的一笔`
              : scoped
                ? (data.hasMore ? "最近 5,000 笔里，所选领域最早的一笔" : "所选领域的第一笔成交")
                : (data.hasMore ? "这 5,000 笔里最早的一笔" : "第一笔成交")}</p>
          </div>
        </div>
      </article>

      <article class="panel wide rank-panel" data-rank="winners" data-open-id="" data-trade-index="0">
        <header>
          <h3>盈利最多的 10 个市场</h3>
          <p>按已结束市场的盈利金额排序。比例的分母是${scoped ? "所选领域的全部盈利" : "全部盈利"}，不是净盈亏。平均买入成本是该市场的买入成交额 ÷ 买入份额，保留两位小数。平均持仓天数按份额加权，未结束的份额不算。成交明细默认收起。</p>
        </header>
        ${currentWinners.length ? `
          <p class="rank-total">这 ${currentWinners.length.toLocaleString("zh-CN")} 个市场盈利合计 <strong class="${pnlClass(winnerPnl)}">${signedMoney(winnerPnl)}</strong>，占全部盈利 <strong>${percent.format(winnerShare)}</strong>。</p>
          <div class="table-wrap">
            <table class="rank-table">
              <thead>
                <tr>
                  <th>市场</th>
                  <th>领域</th>
                  <th class="figure">盈利</th>
                  <th class="figure">占全部盈利</th>
                  <th class="figure">平均买入成本</th>
                  <th class="figure">平均持仓天数</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>${renderRankRows(currentWinners, "", 0, "winners")}</tbody>
            </table>
          </div>
        ` : `<p class="empty">这批已结束的市场里没有盈利。</p>`}
      </article>

      <article class="panel wide rank-panel" data-rank="volume" data-open-id="" data-trade-index="0">
        <header>
          <h3>成交金额最大的 10 个市场</h3>
          <p>按买入和卖出的成交额合计排序，未结束的市场也计入。比例的分母是${scoped ? "所选领域全部市场的成交金额" : "全部市场的成交金额"}。盈利只统计已经结束的市场，未结束显示为「未结束」。平均买入成本保留两位小数。平均持仓天数按份额加权，未结束的份额不算。成交明细默认收起。</p>
        </header>
        ${currentVolume.length ? `
          <p class="rank-total">这 ${currentVolume.length.toLocaleString("zh-CN")} 个市场成交金额合计 <strong>${money.format(volumeNotional)}</strong>，占全部成交 <strong>${percent.format(volumeShare)}</strong>。</p>
          <div class="table-wrap">
            <table class="rank-table rank-volume">
              <thead>
                <tr>
                  <th>市场</th>
                  <th>领域</th>
                  <th class="figure">成交金额</th>
                  <th class="figure">占全部成交</th>
                  <th class="figure">盈利</th>
                  <th class="figure">平均买入成本</th>
                  <th class="figure">平均持仓天数</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>${renderRankRows(currentVolume, "", 0, "volume")}</tbody>
            </table>
          </div>
        ` : `<p class="empty">这批成交里没有可统计的成交金额。</p>`}
      </article>

      <article class="panel">
        <header><h3>累计盈亏</h3><p>已结束市场的盈亏合计。收益率 = 累计盈亏 ÷ 这些市场的买入成本。</p></header>
        <strong class="num hero ${pnlClass(perf.pnl)}">${signedMoney(perf.pnl)}</strong>
        <p class="ratio">${perf.returnRate == null ? "没有可计算的买入成本" : `收益率 ${percent.format(perf.returnRate)}`}</p>
        <ul class="fine">
          <li>已结束 ${perf.decided.toLocaleString("zh-CN")} 个市场</li>
          <li>未结束 ${perf.open.toLocaleString("zh-CN")} 个，持仓盈亏未计入</li>
          <li>计入的买入成本 ${perf.cost > 0 ? money.format(perf.cost) : "—"}</li>
        </ul>
      </article>

      <article class="panel">
        <header><h3>平均盈利 / 平均亏损</h3><p>盈利市场的平均赚取，和亏损市场的平均亏掉。</p></header>
        <div class="split">
          <div>
            <span class="label buy">平均盈利</span>
            <strong class="num date ${pnlClass(perf.avgWin)}">${perf.avgWin == null ? "—" : signedMoney(perf.avgWin)}</strong>
            <p class="muted">${perf.wins.toLocaleString("zh-CN")} 个盈利市场</p>
          </div>
          <div>
            <span class="label sell">平均亏损</span>
            <strong class="num date ${pnlClass(perf.avgLoss == null ? null : -perf.avgLoss)}">${perf.avgLoss == null ? "—" : signedMoney(-perf.avgLoss)}</strong>
            <p class="muted">${perf.losses.toLocaleString("zh-CN")} 个亏损市场</p>
          </div>
        </div>
      </article>

      <article class="panel">
        <header><h3>盈亏比与期望值</h3><p>盈亏比 = 平均盈利 ÷ 平均亏损。期望值是每个已结束市场的平均盈亏。</p></header>
        <div class="split">
          <div>
            <span class="label">盈亏比</span>
            <strong class="num hero">${formatRatio(perf.payoffRatio)}</strong>
          </div>
          <div>
            <span class="label">期望值</span>
            <strong class="num date ${pnlClass(perf.expectancy)}">${signedMoney(perf.expectancy)}</strong>
          </div>
        </div>
      </article>

      <article class="panel">
        <header><h3>夏普 / 索提诺</h3><p>按北京时间的自然日盈亏计算，没有成交的日子记为 0。无风险利率按 0，并按 365 天年化。</p></header>
        <div class="split">
          <div>
            <span class="label">夏普</span>
            <strong class="num hero">${formatRatio(perf.sharpe)}</strong>
          </div>
          <div>
            <span class="label">索提诺</span>
            <strong class="num hero">${formatRatio(perf.sortino)}</strong>
          </div>
        </div>
        <p class="muted">样本 ${perf.sampleDays.toLocaleString("zh-CN")} 个自然日${perf.sampleDays < 2 ? "，不足两天，无法计算" : ""}。</p>
      </article>

      <article class="panel">
        <header><h3>利润因子</h3><p>全部盈利金额 ÷ 全部亏损金额。</p></header>
        <strong class="num hero">${formatRatio(perf.profitFactor)}</strong>
        <ul class="fine">
          <li>全部盈利 ${money.format(perf.grossProfit)}</li>
          <li>全部亏损 ${money.format(perf.grossLoss)}</li>
          ${perf.breakeven ? `<li>打平 ${perf.breakeven.toLocaleString("zh-CN")} 个市场</li>` : ""}
        </ul>
      </article>
    </section>
  `;
}

function formatWinRate(item) {
  if (!item.decided) return "未结束";
  return `${item.wins.toLocaleString("zh-CN")}/${item.decided.toLocaleString("zh-CN")}（${percent.format(item.winRate)}）`;
}

function formatDomainProfit(item) {
  const profit = Number.isFinite(item.profit) ? item.profit : 0;
  const amount = Math.abs(profit) < 0.005 ? money.format(0) : (profit > 0 ? money.format(profit) : signedMoney(profit));
  const share = Number.isFinite(item.profitShare) ? item.profitShare : 0;
  const shareText = share < -0.0005 ? `−${percent.format(Math.abs(share))}` : percent.format(share);
  return `${amount}（${shareText}）`;
}

function formatBucketWin(row) {
  if (!row.markets) return "—";
  return formatWinRate(row);
}

function formatExpectation(value) {
  if (value == null) return "—";
  return edgeDigits.format(value);
}

const EXPECTATION_HINT = "按当前胜率和平均价格，买入一份额预期赚多少钱";

function expectationHead() {
  return `<span class="with-hint">期望<button type="button" class="hint" aria-expanded="false" aria-label="期望说明">?<span class="hint-pop">${EXPECTATION_HINT}</span></button></span>`;
}

function formatSlip(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  const body = priceDigits.format(Math.abs(value));
  if (value > 0) return `+$${body}`;
  if (value < 0) return `−$${body}`;
  return `$${body}`;
}

function slipClass(value) {
  if (value == null || !Number.isFinite(value) || Math.abs(value) < 5e-5) return "";
  return value > 0 ? "worse" : "better";
}

const slipRate = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  signDisplay: "exceptZero",
});

function formatSlipRate(value) {
  if (value == null || !Number.isFinite(value)) return "—";
  return slipRate.format(value);
}

function renderCopySlippage(stats) {
  const copy = stats.copy;
  if (!copy) return "";
  const intro = `按对方每一笔成交估算：晚 ${COPY_DELAY_SECONDS} 秒，用相同的美元金额，在随后 ${COPY_WINDOW_SECONDS} 秒内去吃同一结果代币、同一方向的市场成交。买入只吃之后的主动买入，卖出只吃之后的主动卖出，按时间把金额凑满；同一代币上更早的跟单先占用这些成交。滑点是你的成交均价相对对方价格的差，滑点百分比是这个差除以对方价格。正数表示你更差：买得更贵，或卖得更便宜。中位数、分位和折合金额只统计这 ${COPY_WINDOW_SECONDS} 秒内金额能全部跟满的成交。窗口里金额不够的记为没跟满，不拿最后一笔价格充数。成交流太长、没有读到这一段的，单独计为未读到。对方当时是挂单还是吃单，这里都不区分，一律按你用市价去吃。这个数是下限，你自己的单还会再吃掉一截深度。`;
  if (!copy.attempted) {
    return `
      <article class="panel wide" id="copy-slippage">
        <header><h3>跟单滑点</h3><p>${intro}</p></header>
        <p class="empty">这批成交里没有可以估算的跟单。</p>
      </article>
    `;
  }
  const shortfall = copy.partial + copy.miss;
  const shortfallUsdc = copy.partialUsdc + copy.missUsdc;
  const sides = [
    copy.buyCount ? `跟买中位数 ${formatSlip(copy.buyMedian)}，${formatSlipRate(copy.buyMedianRate)}（${copy.buyCount.toLocaleString("zh-CN")} 笔）` : "",
    copy.sellCount ? `跟卖中位数 ${formatSlip(copy.sellMedian)}，${formatSlipRate(copy.sellMedianRate)}（${copy.sellCount.toLocaleString("zh-CN")} 笔）` : "",
  ].filter(Boolean);
  return `
    <article class="panel wide" id="copy-slippage">
      <header><h3>跟单滑点</h3><p>${intro}</p></header>
      <div class="split three">
        <div>
          <span class="label">中位数</span>
          <strong class="num ${slipClass(copy.median)}">${formatSlip(copy.median)}</strong>
          <p class="slip-rate ${slipClass(copy.medianRate)}">${formatSlipRate(copy.medianRate)}</p>
          <p class="muted">跟满 ${copy.filled.toLocaleString("zh-CN")} 笔</p>
        </div>
        <div>
          <span class="label">75 分位</span>
          <strong class="num ${slipClass(copy.p75)}">${formatSlip(copy.p75)}</strong>
          <p class="slip-rate ${slipClass(copy.p75Rate)}">${formatSlipRate(copy.p75Rate)}</p>
          <p class="muted">金额加权 ${formatSlip(copy.weighted)}，${formatSlipRate(copy.weightedRate)}</p>
        </div>
        <div>
          <span class="label">90 分位</span>
          <strong class="num ${slipClass(copy.p90)}">${formatSlip(copy.p90)}</strong>
          <p class="slip-rate ${slipClass(copy.p90Rate)}">${formatSlipRate(copy.p90Rate)}</p>
          <p class="muted">${copy.filled ? `折合 ${money.format(copy.cost)}` : "没有全部跟满的成交"}</p>
        </div>
      </div>
      <ul class="fine">
        <li>跟满 ${copy.filled.toLocaleString("zh-CN")} 笔，金额 ${money.format(copy.filledUsdc)}，占尝试金额 ${copy.attemptedUsdc > 0 ? percent.format(copy.filledUsdc / copy.attemptedUsdc) : "—"}</li>
        ${copy.filled ? `<li>滑点折合 ${money.format(copy.cost)}，占跟满金额 ${percent.format(copy.cost / copy.filledUsdc)}</li>` : ""}
        <li>没跟满 ${shortfall.toLocaleString("zh-CN")} 笔，金额 ${money.format(shortfallUsdc)}${copy.partial ? `。其中 ${copy.partial.toLocaleString("zh-CN")} 笔只成交了一部分，已成交 ${money.format(copy.partialFilledUsdc)}，没有计入上面的滑点` : ""}</li>
        ${copy.unread ? `<li>未读到 ${copy.unread.toLocaleString("zh-CN")} 笔，金额 ${money.format(copy.unreadUsdc)}。这些市场的成交流太长，没有读到下单后的 ${COPY_WINDOW_SECONDS} 秒</li>` : ""}
        ${sides.length ? `<li>${sides.join("，")}</li>` : ""}
      </ul>
    </article>
  `;
}

function renderPriceMerge(rows) {
  const chosen = selectedPriceIndexes.map((index) => rows[index]).filter(Boolean);
  const hint = chosen.length === 0
    ? "点下面的价格档可以多选。选中两档及以上后，在这里看合并后的金额、均价、占比、笔数、胜率和期望。"
    : chosen.length === 1
      ? `已选 ${chosen[0].label}。再选一档，就能把这几档合起来看。`
      : `已选 ${chosen.map((row) => row.label).join("、")}。均价按份额加权。胜率按市场去重，同一市场落在多档里只算一次。占比的分母仍是全部买入金额。`;
  const merged = chosen.length >= 2 ? combinePriceBuckets(chosen) : null;
  return `
    <div class="price-merge">
      <div class="price-merge-title">
        <p>${escapeHtml(hint)}</p>
        ${chosen.length ? `<button type="button" data-price-clear>清除</button>` : ""}
      </div>
      ${merged ? `
        <div class="split three">
          <div>
            <span class="label">买入金额</span>
            <strong class="num date">${money.format(merged.usdc)}</strong>
            <p class="muted">占比 ${percent.format(merged.share)} · ${merged.count.toLocaleString("zh-CN")} 笔</p>
          </div>
          <div>
            <span class="label">均价</span>
            <strong class="num date">${merged.avgPrice == null ? "—" : price.format(merged.avgPrice)}</strong>
            <p class="muted">买入成交额 ÷ 买入份额</p>
          </div>
          <div>
            <span class="label">胜率</span>
            <strong class="num date">${formatBucketWin(merged)}</strong>
            <p class="muted">期望 ${formatExpectation(merged.expectation)}</p>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

function renderPriceBuckets(stats) {
  const rows = stats.priceBuckets || [];
  const chosen = new Set(selectedPriceIndexes);
  return `
    <section class="panel" id="price-bands">
      <header>
        <h3>买入价格分布</h3>
        <p>按每笔买入的价格分组，每 0.20 一档。小于 0.20 不含 0.20；之后每档含下限、不含上限，0.80–1.00 含 1.00。金额是价格 × 份额，占比的分母是当前范围内的全部买入金额。均价是该档买入成交额 ÷ 买入份额。胜率按市场算：这一档里有过买入、并且已经结束的市场里，赚钱的占多少。未结束不进分母。同一市场可以出现在多档。期望 = (1 − 均价) × 胜率 − 均价 × (1 − 胜率)，没有已结束市场时显示「—」。点价格档可以多选。选中两档及以上时，上方按这些档合并：金额和笔数相加，均价按份额加权，占比的分母仍是全部买入金额，胜率按市场去重。每个价格带再按其中最大的一笔买入分成五档，每 20% 一档，只统计这一档里的单笔买入。金额范围按整数显示。均额是该金额区间的买入金额合计 ÷ 笔数，占比的分母是这个价格带的买入笔数。正好等于 20% 分界的归入下一档。金额分档不并入合并结果。</p>
      </header>
      ${renderPriceMerge(rows)}
      <div class="price-row price-head">
        <span>价格</span>
        <span></span>
        <span>买入金额</span>
        <span>均价</span>
        <span>占比</span>
        <span>笔数</span>
        <span>胜率</span>
        ${expectationHead()}
      </div>
      ${rows.map((row, index) => `
        <div class="price-band${chosen.has(index) ? " is-picked" : ""}">
          <div class="price-row">
            <button type="button" class="price-pick" data-price-index="${index}" aria-pressed="${chosen.has(index) ? "true" : "false"}">${escapeHtml(row.label)}</button>
            <span class="bar-track"><span style="width:${Math.max(row.share * 100, row.usdc > 1e-8 ? 1.2 : 0)}%"></span></span>
            <span class="price-amount">${money.format(row.usdc)}</span>
            <span class="price-avg">${row.avgPrice == null ? "—" : price.format(row.avgPrice)}</span>
            <span class="price-share">${percent.format(row.share)}</span>
            <span class="price-count">${row.count.toLocaleString("zh-CN")}</span>
            <span class="price-win">${formatBucketWin(row)}</span>
            <span class="price-edge">${formatExpectation(row.expectation)}</span>
          </div>
          ${renderPriceAmountSplit(row.amounts)}
        </div>
      `).join("")}
    </section>
  `;
}

function paintPriceBands() {
  const host = report.querySelector("#price-bands");
  if (!host || !priceBucketStats) return;
  const open = [...host.querySelectorAll(".price-band")].map((band) => Boolean(band.querySelector("details")?.open));
  host.outerHTML = renderPriceBuckets(priceBucketStats);
  const next = report.querySelector("#price-bands");
  [...next.querySelectorAll(".price-band")].forEach((band, index) => {
    const details = band.querySelector("details");
    if (details && open[index]) details.open = true;
  });
}

function renderPriceAmountSplit(rows) {
  if (!rows?.some((row) => row.count)) return "";
  return `
    <details class="price-split">
      <summary>金额分档</summary>
      <div class="price-split-body">
        <div class="price-split-row price-split-head">
          <span>金额范围</span>
          <span>均额</span>
          <span>笔数</span>
          <span>占比</span>
          <span>胜率</span>
          ${expectationHead()}
        </div>
        ${rows.map((row) => `
          <div class="price-split-row">
            <span class="price-split-range">${moneyWhole.format(row.from)}–${moneyWhole.format(row.to)}</span>
            <span class="price-split-avg">${row.avgAmount == null ? "—" : money.format(row.avgAmount)}</span>
            <span class="price-split-count">${row.count.toLocaleString("zh-CN")}</span>
            <span class="price-split-share">${percent.format(row.share)}</span>
            <span class="price-split-win">${formatBucketWin(row)}</span>
            <span class="price-split-edge">${formatExpectation(row.expectation)}</span>
          </div>
        `).join("")}
      </div>
    </details>
  `;
}

function renderAmountTable(rows, countLabel) {
  return `
    <div class="amount-row amount-head">
      <span>区间</span>
      <span></span>
      <span>金额范围</span>
      <span>均额</span>
      <span>${countLabel}</span>
      <span>占比</span>
      <span>胜率</span>
      ${expectationHead()}
    </div>
    ${rows.map((row) => `
      <div class="amount-row">
        <span class="amount-label">${escapeHtml(row.label)}</span>
        <span class="bar-track"><span style="width:${Math.max(row.share * 100, row.count ? 1.2 : 0)}%"></span></span>
        <span class="amount-range">${moneyWhole.format(row.from)}–${moneyWhole.format(row.to)}</span>
        <span class="amount-avg">${row.avgAmount == null ? "—" : money.format(row.avgAmount)}</span>
        <span class="amount-count">${row.count.toLocaleString("zh-CN")}</span>
        <span class="amount-share">${percent.format(row.share)}</span>
        <span class="amount-win">${formatBucketWin(row)}</span>
        <span class="amount-edge">${formatExpectation(row.expectation)}</span>
      </div>
    `).join("")}
  `;
}

function formatMultiple(value) {
  return value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function renderCopyThreshold(data, domains) {
  const days = windowDays > 0 ? windowDays : 90;
  const row = buySizeThreshold(scopedTrades(data, domains, days, null, null));
  const windowLabel = windowDays > 0 ? `最近 ${windowDays} 天` : "最近 90 天";
  const cutoff = Date.now() / 1000 - days * 86400;
  const shortWindow = data.hasMore && data.from != null && data.from > cutoff;
  const scope = [
    windowDays > 0 ? "跟着页头所选的时间范围。" : "页头选「全部」时，这一栏仍用最近 90 天。",
    domains.length ? "只统计所选领域。" : "",
    "页头的单笔金额筛选不参与。",
    shortWindow ? `已加载的成交最早只到 ${clock.format(data.from * 1000)}，没有覆盖完整的 ${days} 天。` : "",
  ].filter(Boolean).join("");
  const moneyOrDash = (value) => (value == null ? "—" : money.format(value));
  let reading = "这段里没有买入。";
  if (row.count) {
    const parts = [`${windowLabel}共 ${row.count.toLocaleString("zh-CN")} 笔买入。`];
    if (row.p90 != null) {
      parts.push(`大于 ${money.format(row.p90)} 的有 ${row.above.toLocaleString("zh-CN")} 笔（${percent.format(row.aboveShare)}）。`);
    }
    if (row.ratio != null) {
      const gap = row.separates ? "单笔大小能区分大单。" : "单笔金额拉得不够开。";
      parts.push(`90 分位是中位数的 ${formatMultiple(row.ratio)} 倍，${gap}`);
    }
    if (row.count < 20) parts.push("买入不到 20 笔，90 分位还不稳定。");
    reading = parts.join("");
  }
  return `
    <section class="panel" id="copy-size">
      <header>
        <h3>单笔跟单门槛</h3>
        <p>按每一笔买入计算，金额是价格 × 份额，卖出不计。中位数是这个地址平常的一笔。75 分位表示大约四分之一的买入比它更大。90 分位表示大约一成比它更大，跟单可以设成大于这个金额。90 分位达到中位数的 2 倍，才算单笔大小能区分大单。${scope}</p>
      </header>
      <div class="split three">
        <div>
          <span class="label">90 分位</span>
          <strong class="num date">${moneyOrDash(row.p90)}</strong>
          <p class="muted">跟单门槛</p>
        </div>
        <div>
          <span class="label">75 分位</span>
          <strong class="num date">${moneyOrDash(row.p75)}</strong>
          <p class="muted">比平时大</p>
        </div>
        <div>
          <span class="label">中位数</span>
          <strong class="num date">${moneyOrDash(row.median)}</strong>
          <p class="muted">平常的一笔</p>
        </div>
      </div>
      <p class="copy-read">${escapeHtml(reading)}</p>
    </section>
  `;
}

function copyCapitalTrades(data, domains) {
  return scopedTrades(data, domains, windowDays > 0 ? windowDays : null, null, null);
}

function copyCapitalNumbers() {
  const ratioText = copyRatioInput.trim();
  const skipText = copySkipInput.trim();
  const ratioPercent = ratioText === "" ? null : Number(ratioText);
  const minimum = skipText === "" ? null : Number(skipText);
  const ratioReady = ratioPercent != null && Number.isFinite(ratioPercent) && ratioPercent > 0;
  const minimumReady = minimum == null || (Number.isFinite(minimum) && minimum >= 0);
  return { ratioPercent, minimum, ratioReady, minimumReady };
}

function copyCapitalResult(data, domains) {
  const { ratioPercent, minimum, ratioReady, minimumReady } = copyCapitalNumbers();
  if (!ratioReady || !minimumReady) {
    const text = !minimumReady
      ? "小于多少元不跟单，要填 0 或正数。留空表示每笔买入都跟。"
      : "填写大于 0 的跟单比例后，这里显示最高占用资金。10 表示跟对方每笔金额的 10%。";
    return `<p class="copy-read">${escapeHtml(text)}</p>`;
  }
  const usage = copyCapitalUsage(copyCapitalTrades(data, domains), data.marketInfo, { ratioPercent, minimum });
  const when = usage.peakAt ? `峰值出现在 ${clock.format(usage.peakAt * 1000)}。` : "";
  const skipped = minimum != null && minimum > 0
    ? `小于 ${money.format(minimum)} 跳过 ${usage.skipped.toLocaleString("zh-CN")} 笔。`
    : `每笔买入都跟，共 ${usage.buys.toLocaleString("zh-CN")} 笔。`;
  const band = (value) => (value == null ? "—" : money.format(value));
  return `
    <strong class="num hero">${money.format(usage.peak || 0)}</strong>
    <p class="muted">最高占用资金</p>
    <div class="split three">
      <div>
        <span class="label">90 分位</span>
        <strong class="num date">${band(usage.p90)}</strong>
        <p class="muted">九成时间不超过</p>
      </div>
      <div>
        <span class="label">75 分位</span>
        <strong class="num date">${band(usage.p75)}</strong>
        <p class="muted">四分之三时间不超过</p>
      </div>
      <div>
        <span class="label">50 分位</span>
        <strong class="num date">${band(usage.p50)}</strong>
        <p class="muted">一半时间不超过</p>
      </div>
    </div>
    <p class="copy-read">当前仍占用 ${money.format(usage.current || 0)}。跟了 ${usage.copied.toLocaleString("zh-CN")} 笔。${skipped}${when}</p>
  `;
}

function renderCopyCapital(data, domains) {
  const scope = [
    windowDays > 0 ? `跟着页头所选的最近 ${windowDays} 天。` : "按已加载的全部成交计算。",
    domains.length ? "只统计所选领域。" : "",
    "页头的单笔金额筛选不参与。",
    data.hasMore ? "更早的成交不在已加载的记录里，峰值只覆盖这一段。" : "",
  ].filter(Boolean).join("");
  return `
    <section class="panel" id="copy-capital">
      <header>
        <h3>跟单资金占用</h3>
        <p>按比例跟每一笔买入，金额是对方这笔的价格 × 份额。小于设定金额的买入不跟。占用按跟到的成本计：买入增加，卖出按先进先出释放对应成本，市场结算后剩余仓位也释放。最高占用是这段时间里同时压着的资金峰值。50、75、90 分位按占用持续的时间计算，从第一笔跟到的买入算到现在，中间空仓也计入。90 分位表示九成时间里占用不超过这个数。卖出价格不影响占用。${scope}</p>
      </header>
      <form class="copy-capital-form" data-copy-capital>
        <label>跟单比例
          <input data-copy-ratio type="number" min="0" step="any" inputmode="decimal" value="${escapeHtml(copyRatioInput)}" placeholder="10">
          <span>%</span>
        </label>
        <label>小于
          <input data-copy-min type="number" min="0" step="any" inputmode="decimal" value="${escapeHtml(copySkipInput)}" placeholder="不限">
          <span>元的不跟单</span>
        </label>
      </form>
      <div id="copy-capital-result">${copyCapitalResult(data, domains)}</div>
    </section>
  `;
}

function renderAmountBuckets(stats) {
  const buckets = stats.amountBuckets || { markets: [], trades: [] };
  return `
    <section class="panel" id="amount-bands">
      <header>
        <h3>买入金额分布</h3>
        <p>金额是价格 × 份额。下面分市场和单笔两张表，各自按当前范围内的最大买入金额分成五档，每 20% 一档。正好等于分界的归入下一档，最大的仍在 80–100%。占比是该档的市场数或笔数，除以这一张表的合计。均额是该区间买入金额合计 ÷ 市场数或笔数。胜率按市场算，已结束且赚钱才算胜，未结束不进分母。期望 = (1 − 均价) × 胜率 − 均价 × (1 − 胜率)，这里的均价是该区间买入成交额 ÷ 买入份额。按市场时每个市场只在自己的金额档；按交易时，这一档里有过买入的市场都计入，同一市场可以出现在多档。</p>
      </header>
      <div class="amount-block">
        <h4>按市场</h4>
        <p>一个市场的买入金额，是这个市场里全部买入的合计。只统计有买入的市场。</p>
        ${renderAmountTable(buckets.markets, "市场数")}
      </div>
      <div class="amount-block">
        <h4>按交易</h4>
        <p>每一笔买入单独计算。卖出不计入。</p>
        ${renderAmountTable(buckets.trades, "笔数")}
      </div>
    </section>
  `;
}

function renderDomainTabs(categories, domains) {
  const chosen = new Set(domains);
  const tabs = [
    `<button type="button" data-domain-all aria-pressed="${domains.length ? "false" : "true"}">全部</button>`,
    ...categories.map((item, index) => `
      <button type="button" data-domain-index="${index}" aria-pressed="${chosen.has(item.name) ? "true" : "false"}">${escapeHtml(domainLabel(item.name))}</button>
    `),
  ];
  return `<div class="domain-tabs" role="group" aria-label="市场领域">${tabs.join("")}</div>`;
}

function renderDomain(item, index, domains) {
  const pressed = domains.includes(item.name);
  return `
    <section class="domain">
      <button type="button" class="bar-row" data-domain-index="${index}" aria-pressed="${pressed ? "true" : "false"}" aria-label="${escapeHtml(domainLabel(item.name))}">
        <span class="bar-name">${escapeHtml(item.name)}</span>
        <span class="bar-track"><span style="width:${Math.max(item.share * 100, item.count ? 1.2 : 0)}%"></span></span>
        <span class="bar-count">${item.count.toLocaleString("zh-CN")}</span>
        <span class="bar-share">${percent.format(item.share)}</span>
        <span class="bar-win">${formatWinRate(item)}</span>
        <span class="bar-profit">${formatDomainProfit(item)}</span>
      </button>
      <details class="fold" data-domain-panel="${escapeHtml(item.name)}" data-mode="time" data-time-index="0" data-market-index="0" data-open-id="" data-trade-index="0">
        <summary>明细 · ${item.trades.length.toLocaleString("zh-CN")} 笔</summary>
        <div class="views">
          <button type="button" data-view="time" class="active">按时间</button>
          <button type="button" data-view="market">按市场</button>
        </div>
        <div class="detail-body"></div>
      </details>
    </section>
  `;
}

function render(data, full, view, domain, scroll) {
  const stats = view.stats;
  priceBucketStats = stats;
  selectedPriceIndexes = selectedPriceIndexes.filter((index) => index < (stats.priceBuckets || []).length);
  const hold = stats.holdToSettlement;
  currentCategories = full.categories;
  const ratio = hold.settled > 0 ? hold.qualified / hold.settled : null;
  const displayName = data.name || data.pseudonym || "未命名地址";
  const windowText = view.from && view.to
    ? `${clock.format(view.from * 1000)} – ${clock.format(view.to * 1000)}（北京时间）`
    : "时间未知";
  const scoped = domain.length > 0;
  const scopeName = scoped ? domain.map(domainLabel).join("、") : "";
  const overall = full.performance;
  const overallRate = overall.decided
    ? `${overall.wins.toLocaleString("zh-CN")}/${overall.decided.toLocaleString("zh-CN")}（${percent.format(overall.wins / overall.decided)}）`
    : "—";
  const amountText = amountPhrase();
  const timeText = windowDays > 0 ? `最近${windowDays}天` : "";
  const kicker = scoped || amountText || timeText
    ? [scopeName, timeText, amountText, `${view.tradeCount.toLocaleString("zh-CN")} 笔`].filter(Boolean).join(" · ")
    : (data.hasMore ? "最近 5,000 笔成交" : `全部 ${data.tradeCount.toLocaleString("zh-CN")} 笔成交`);

  report.hidden = mode !== "single";
  report.innerHTML = `
    <section class="summary">
      <div>
        <p class="kicker">${escapeHtml(kicker)}</p>
        <h2>${escapeHtml(displayName)}</h2>
        <p class="address"><a href="https://polymarket.com/profile/${data.address}" target="_blank" rel="noreferrer">${data.address}</a></p>
        <div class="cache-line">
          <p>${data.fromCache
            ? data.tapeFetched
              ? `本地缓存 · 成交查询于 ${clock.format(data.cachedAt)}，这次补上了跟单滑点`
              : `本地缓存 · 查询于 ${clock.format(data.cachedAt)}，这次没有重新请求`
            : data.saved
              ? "已保存在这个浏览器，再次查询这个地址会直接使用"
              : "这次没能写入本地缓存"}</p>
          <button type="button" data-refresh>重新获取</button>
        </div>
      </div>
      <dl>
        <div><dt>成交</dt><dd>${view.tradeCount.toLocaleString("zh-CN")}</dd></div>
        <div><dt>市场</dt><dd>${stats.marketCount.toLocaleString("zh-CN")}</dd></div>
        <div><dt>时间范围</dt><dd>${windowText}</dd></div>
      </dl>
    </section>

    <form class="amount-filter" data-amount-filter>
      <div class="filter-line">
        <label for="min-notional">单笔买入</label>
        <input id="min-notional" data-min-notional type="number" min="0" step="any" inputmode="decimal" value="${minNotional == null ? "" : escapeHtml(String(minNotional))}" placeholder="大于">
        <span aria-hidden="true">–</span>
        <input id="max-notional" data-max-notional type="number" min="0" step="any" inputmode="decimal" value="${maxNotional == null ? "" : escapeHtml(String(maxNotional))}" placeholder="小于" aria-label="小于">
        <span>美元</span>
        <button type="submit">应用</button>
        ${amountActive() ? `<button type="button" data-clear-min>清除</button>` : ""}
      </div>
      <div class="filter-line">
        <span>时间范围</span>
        <div class="filter-picks">
          <button type="button" data-window-days="" aria-pressed="${windowDays == null ? "true" : "false"}">全部</button>
          ${TIME_WINDOWS.map((days) => `<button type="button" data-window-days="${days}" aria-pressed="${windowDays === days ? "true" : "false"}">最近${days}天</button>`).join("")}
        </div>
      </div>
      <p>${filterHelp(data)}</p>
    </form>

    ${renderDomainTabs(full.categories, domain)}

    <section class="panel" id="categories">
      <header>
        <h3>市场领域</h3>
        <p>一个市场只计一次。占比是该领域的市场数占全部市场。胜率是盈利市场 / 已结束市场，括号里是这个比例；卖出或持有到结算后赚钱才算盈利。总胜率 ${overallRate}。利润是该领域每个市场的盈亏相加，和明细里的盈亏同一口径，未结算的剩余份额按当前筹码价格计入；括号里是占全部领域利润合计的比例。读不到价格的市场不计入。上面的标签可以多选，决定这一栏以下的统计范围，这一栏本身始终按全部领域计算。点某一行同样可以加入或移出。明细默认收起，每页 ${PAGE_SIZE} 条。</p>
      </header>
      <p class="scope-line">${scoped
        ? `当前只看${escapeHtml(scopeName)}。页头和下面的统计都只含所选领域，占比的分母也是所选领域自己的合计。注册日期仍是整个账户。`
        : "当前是全部领域。"}${timeText ? `时间筛选下，只含最近 ${windowDays} 天的成交。` : ""}${amountText ? `金额筛选下，只含${amountText} 的成交。` : ""}</p>
      <div class="bar-row bar-head">
        <span></span>
        <span></span>
        <span>市场数</span>
        <span>占比</span>
        <span>胜率</span>
        <span>利润</span>
      </div>
      <div class="domains">
        ${full.categories.map((item, index) => renderDomain(item, index, domain)).join("") || `<p class="empty">没有可归类的市场。</p>`}
      </div>
    </section>

    <section class="metrics">
      <article class="panel">
        <header><h3>买入与卖出</h3><p>次数是成交笔数，数量是份额。</p></header>
        <div class="split">
          <div>
            <span class="label buy">买入</span>
            <strong class="num">${stats.buys.count.toLocaleString("zh-CN")}</strong>
            <em>笔</em>
            <p>${shares.format(stats.buys.shares)} 份</p>
            <p class="muted">成交额 ${money.format(stats.buys.usdc)}</p>
          </div>
          <div>
            <span class="label sell">卖出</span>
            <strong class="num">${stats.sells.count.toLocaleString("zh-CN")}</strong>
            <em>笔</em>
            <p>${shares.format(stats.sells.shares)} 份</p>
            <p class="muted">成交额 ${money.format(stats.sells.usdc)}</p>
          </div>
        </div>
      </article>

      <article class="panel">
        <header><h3>平均持有时长</h3><p>同一结果代币按先进先出，按份额加权。</p></header>
        <strong class="num hero">${formatDuration(stats.avgHoldSeconds)}</strong>
        <ul class="fine">
          <li>已计入 ${shares.format(stats.holdShares)} 份</li>
          <li>仍持有、尚未结算 ${shares.format(stats.openShares)} 份</li>
          <li>窗口前已持有、窗口内才卖出 ${shares.format(stats.unmatchedSellShares)} 份，时长无法还原</li>
        </ul>
      </article>

      <article class="panel">
        <header><h3>买入持仓至结算</h3><p>已结算市场中，买入后直到结算都没有卖出。</p></header>
        <p class="fraction"><span class="num">${hold.settled ? hold.qualified.toLocaleString("zh-CN") : "—"}</span><span>/</span><span class="num">${hold.settled ? hold.settled.toLocaleString("zh-CN") : "—"}</span></p>
        <p class="ratio">${ratio == null ? "这批成交里没有已结算市场" : `${percent.format(ratio)} 的已结算市场`}</p>
        <ul class="fine">
          <li>结算前卖出过 ${hold.soldBeforeSettlement.toLocaleString("zh-CN")}</li>
          <li>没有买入 ${hold.noBuy.toLocaleString("zh-CN")}</li>
          <li>结算后才买入 ${hold.boughtAfter.toLocaleString("zh-CN")}</li>
          ${hold.unknown ? `<li>结算状态未知 ${hold.unknown.toLocaleString("zh-CN")}</li>` : ""}
        </ul>
      </article>

      <article class="panel">
        <header><h3>平均买入成本</h3><p>买入成交额 ÷ 买入份额，即加权平均价格。</p></header>
        <strong class="num hero">${stats.avgBuyCost == null ? "—" : price.format(stats.avgBuyCost)}</strong>
        <p class="muted">每份付出的 USDC</p>
      </article>

      <article class="panel">
        <header><h3>平均买入金额</h3><p>买入成交额 ÷ 买入笔数。</p></header>
        <strong class="num hero">${stats.avgBuyAmount == null ? "—" : money.format(stats.avgBuyAmount)}</strong>
        <p class="muted">每一笔买入的平均成交额</p>
      </article>

      ${renderCopySlippage(stats)}
    </section>

    ${renderPriceBuckets(stats)}

    ${renderCopyThreshold(data, domain)}

    ${renderCopyCapital(data, domain)}

    ${renderAmountBuckets(stats)}

    ${renderPerformance(data, stats, domain)}

    ${data.warnings.length ? `<ul class="warnings">${data.warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}

    <details class="notes">
      <summary>统计口径</summary>
      <ol>
        <li>除注册日期外，只使用该地址最近 5,000 笔成交，包含挂单成交。更早的成交不参与其他统计。</li>
        <li>跟单滑点按每一笔成交单独估算。跟单比对方晚 ${COPY_DELAY_SECONDS} 秒，金额等于对方这笔的价格 × 份额：买入是花这么多美元，卖出是卖到收回这么多美元。用来成交的是该结果代币在这之后 ${COPY_WINDOW_SECONDS} 秒内、吃单方向相同的市场成交，按时间凑满金额。同一代币上按对方成交时间先后占用这些成交，先到的先用。时间只到秒，正好晚 ${COPY_DELAY_SECONDS} 秒的成交不算，再晚的才算。滑点 = 你的均价 − 对方价格；卖出时反过来。滑点百分比 = 滑点 ÷ 对方价格。正数表示你更差。中位数、75 分位、90 分位按跟满的笔数插值。金额加权用对方这笔的成交额当权重。折合金额 = 滑点 × 你成交到的份额，只加总全部跟满的成交。窗口内金额不够，或一笔都没吃到，都算没跟满，不进入滑点。某个市场的成交流在限定页数内没有读到这笔之后的窗口，算未读到。挂单成交和吃单成交用同一套算法。领域、时间和金额筛选会把没选中的成交从这次估算里拿掉；金额筛选本身不含卖出。</li>
        <li>市场按 condition 计算。一场比赛拆成胜、平、负时，会计成三个市场。</li>
        <li>领域只取 Gamma 事件上的标签，并且只分成五类。政治包含政治、国际、地缘政治、选举；加密、天气、体育各自单独一类。其余都归入其他。不使用市场自己的标签。</li>
        <li>市场领域上面的标签，或领域栏里的一行，都可以多选。页头的成交、市场、时间范围，以及下面的买入、持仓、盈亏、价格分布、金额分布和前十名，都只重算所选领域。盈利占比和成交占比的分母换成所选领域自己的合计。再点一次移出该领域，点「全部」回到全部领域。注册日期不随领域变化。领域栏本身始终按全部领域计算。领域栏的利润是该领域每个市场的盈亏相加，和按市场明细里的盈亏同一口径，未结算的剩余份额按当前筹码价格计入。括号里是占全部领域利润合计的比例。读不到价格的市场不计入。账户累计盈亏、胜率和夏普仍只统计已经结束的市场。</li>
        <li>买入价格分布只统计买入。价格每 0.20 一档：小于 0.20，然后 0.20–0.40、0.40–0.60，以此类推。正好等于分界价格时归入下一档，1.00 仍算在 0.80–1.00。金额是价格 × 份额，占比的分母是当前范围内全部买入金额。均价是该档买入成交额 ÷ 买入份额。胜率按市场算：这一档里有过买入的市场里，已结束且赚钱的占比。未结束不进分母。同一市场的买入落在多档时，每一档都计入。期望 = (1 − 均价) × 胜率 − 均价 × (1 − 胜率)。价格档可以多选。选中两档及以上后，金额和笔数相加，均价仍按份额加权，占比的分母仍是全部买入金额。胜率把这些档里出现过的市场并成一份，同一个市场只算一次。金额分档不并入这个结果。每个价格带再按其中最大的一笔买入分成五档，每 20% 一档。金额范围是该档的美元区间，均额是其中买入金额合计 ÷ 笔数，笔数占比的分母是这个价格带的买入笔数。正好等于 20%、40%、60%、80% 时归入下一档，最大的一笔留在 80–100%。胜率仍按市场算，同一市场的不同买入可以落在多个金额区间。金额分档的期望用这一档自己的均价和胜率。</li>
        <li>单笔跟单门槛只统计买入，金额是这一笔的价格 × 份额。中位数、75 分位、90 分位按笔数插值。大于 90 分位的笔数，是严格大于这个金额的买入。90 分位达到中位数的 2 倍，记为单笔大小能区分大单。页头时间选「全部」时，这一栏用最近 90 天；选了 30、60、90、180 天就用那个范围。领域筛选生效。页头的单笔金额筛选不参与，避免门槛被自己的筛选抬高。已加载的成交如果盖不满这段时间，就只统计已有的部分，并在这一栏写明。买入不到 20 笔时，90 分位不稳定。</li>
        <li>跟单资金占用按设定的比例缩放每一笔买入。10 表示跟对方金额的 10%。小于设定金额的买入不跟，等于设定金额的要跟；留空表示每笔都跟。占用是已经跟到、还没卖出、也还没结算的成本。卖出按同一结果代币先进先出，释放被卖掉份额的成本，不按卖出价格计算。市场结算时，该市场剩余仓位的成本一并释放；没有结算时间的，用该市场最后一笔成交的时间。最高占用是这段过程里占用资金的峰值。50、75、90 分位按占用持续的时间加权：一段水平维持越久，权重越大。计时从第一笔跟到的买入到现在，中间空仓也计入，第一笔之前的日子不计入。页头选了时间范围就只看那段，选「全部」则用已加载的全部成交。领域筛选生效。页头的单笔金额筛选不参与。</li>
        <li>买入金额分布只统计买入，卖出不计入。市场按该市场全部买入合计，交易按每一笔买入。两张表各自用当前范围内的最大买入金额做 100%，每 20% 一档。正好等于 20%、40%、60%、80% 时归入下一档，最大的一笔留在 80–100%。没有买入的市场不计入市场数。均额是该区间买入金额合计 ÷ 市场数或笔数。胜率口径与价格分布相同。期望口径也相同，均价是该区间买入成交额 ÷ 买入份额。按市场时，市场只在自己的金额档里；按交易时，这一档里有过买入的市场计入该档。</li>
        <li>单笔买入可以填一个范围。只填左边表示大于该金额，只填右边表示小于该金额，两个都填表示大于左边并且小于右边。金额是价格 × 份额。卖出不计入，等于边界不算。清除或两边都留空后恢复全部成交。</li>
        <li>时间范围和金额筛选同一层。可选最近 30、60、90、180 天，从现在往前算，只保留这段时间里的成交。点「全部」取消时间限制。它和金额筛选可以一起用：先按时间留下成交，再按单笔买入范围筛选。已加载的成交如果盖不满所选天数，就只统计已有的部分。注册日期不随时间变化。</li>
        <li>持有时长里，卖出视为离场；结算时还没卖掉的份额，用结算时间离场。未结算的持仓不计入平均。</li>
        <li>持有至结算要求：该市场已结算，窗口内有买入，且从第一笔买入到结算时刻没有出现任何卖出。卖掉一部分也算卖出。</li>
        <li>结算状态来自 Polymarket 市场资料。成交记录本身不包含结算时间。</li>
        <li>查过的地址保存在这个浏览器里。再次查询直接读缓存；要更新成交，点「重新获取」。</li>
        <li>买入代币是这笔成交买卖的结果代币。市场结果是结算后的获胜结果，未结算留空。按市场查看时，买入次数和卖出次数分开统计。加权买入成本是该市场买入成交额 ÷ 买入份额，加权卖出成本是卖出成交额 ÷ 卖出份额，没有该方向的成交时显示「—」。这一行的盈亏按当前持仓计算：卖掉的份额按成交价，同一结果代币先进先出；已结算的剩余份额按获胜 $1、失败 $0；未结算的剩余份额按该筹码的当前价格计算。读不到当前价格，或窗口开始前已经持有、这里看不到买入成本的，显示「—」。市场结算时间只显示北京时间的日期，未结算显示「—」。累计买入金额是该市场每一笔买入的价格 × 份额之和，卖出不扣减。收益率 = 这一行的盈亏 ÷ 累计买入金额。年化收益率 = (1 + 收益率) ^ (365 / 持有天数) − 1。持有天数从第一笔买入算到结束：全部卖掉用最后一笔卖出，持有到结算用结算日，还没结算用现在。不足 1 天按 1 天算。收益率小于或等于 −100% 时，年化显示「—」。年化收益率超过 10000% 时显示「>10000%」。持仓时间从第一笔买入算到同一段结束时间，按实际时长显示，不满 1 天不会进位成 1 天。</li>
        <li>盈亏只统计已经结束的市场：份额已全部卖出，或市场已结算且能确定获胜结果。仍持有的未结算仓位不计入盈亏、胜率、利润因子和夏普。</li>
        <li>卖出按成交价计算；持有到结算时，获胜代币按每份 $1，失败代币按 $0。一个市场的合计盈亏大于 0 记为胜利。</li>
        <li>收益率 = 累计盈亏 ÷ 已结束市场的买入成本。盈亏比 = 平均盈利 ÷ 平均亏损。期望值 = 累计盈亏 ÷ 已结束市场数。利润因子 = 全部盈利 ÷ 全部亏损。</li>
        <li>夏普和索提诺用北京时间的每日盈亏，空白日子记为 0，无风险利率按 0，再按 365 天年化。盈亏记在卖出日或结算日。</li>
        <li>盈利前 10 名的占比，分母是当前查看范围里的全部盈利金额。成交金额前 10 名按买入加卖出的成交额排序，占比的分母是当前查看范围里全部市场的成交金额，未结束的市场也计入。每个市场的平均买入成本是买入成交额 ÷ 买入份额；平均持仓天数与全账户持有时长同一口径，再换算成天。窗口开始前已经持有、窗口内才卖出的份额，成本无法还原，不计入盈亏。</li>
      </ol>
    </details>
  `;
  if (scroll && mode === "single") report.scrollIntoView({ behavior: "smooth", block: "start" });
}

function profileName(data) {
  return data.name || data.pseudonym || "未命名地址";
}

function shortAddress(address) {
  const text = String(address || "");
  if (text.length < 12) return text;
  return `${text.slice(0, 6)}…${text.slice(-4)}`;
}

function bestIndex(values, direction) {
  if (direction !== "high" && direction !== "low") return -1;
  const ranked = [];
  values.forEach((value, index) => {
    if (value == null || !Number.isFinite(value)) return;
    ranked.push({ value, index });
  });
  if (ranked.length < 2) return -1;
  ranked.sort((a, b) => (direction === "high" ? b.value - a.value : a.value - b.value));
  const scale = Math.max(Math.abs(ranked[0].value), Math.abs(ranked[1].value), 1);
  if (Math.abs(ranked[0].value - ranked[1].value) <= scale * 1e-6) return -1;
  return ranked[0].index;
}

function readCompareInputs() {
  return [...compareSlots.querySelectorAll("input")].map((node) => node.value);
}

function renderCompareSlots(values) {
  const list = values.slice(0, COMPARE_MAX);
  while (list.length < 2) list.push("");
  compareSlots.innerHTML = list.map((value, index) => `
    <div class="compare-slot">
      <label for="compare-address-${index}">地址 ${index + 1}</label>
      <div class="field">
        <input id="compare-address-${index}" autocomplete="off" spellcheck="false" placeholder="0x… 或 polymarket.com/profile/0x…" value="${escapeHtml(value)}">
        ${list.length > 2 ? `<button type="button" data-remove-slot="${index}" aria-label="移除地址 ${index + 1}">移除</button>` : ""}
      </div>
    </div>
  `).join("");
  compareAdd.hidden = list.length >= COMPARE_MAX;
}

function ensureCompareSlots() {
  if (compareSlotsReady) return;
  compareSlotsReady = true;
  const first = input.value.trim();
  renderCompareSlots(first ? [first, ""] : ["", ""]);
}

function setMode(next) {
  if (next === mode) return;
  stopLoading();
  showStatus("");
  mode = next;
  const comparing = mode === "compare";
  modeSingle.setAttribute("aria-selected", comparing ? "false" : "true");
  modeCompare.setAttribute("aria-selected", comparing ? "true" : "false");
  form.hidden = comparing;
  compareForm.hidden = !comparing;
  report.hidden = comparing || !currentData;
  compareReport.hidden = !comparing || compareLoaded.length === 0;
  lede.textContent = comparing ? COMPARE_LEDE : SINGLE_LEDE;
  if (comparing) ensureCompareSlots();
}

function openAddress(address) {
  input.value = address;
  setMode("single");
  analyze(address);
}

function compareHeads(drafts) {
  return drafts.map((col, index) => {
    const tone = COMPARE_TONES[index % COMPARE_TONES.length];
    return `
      <th>
        <span class="compare-id">
          <span class="compare-swatch" style="background:${tone}"></span>
          <span>${escapeHtml(profileName(col.data))}</span>
          <a href="https://polymarket.com/profile/${col.data.address}" target="_blank" rel="noreferrer">${escapeHtml(shortAddress(col.data.address))}</a>
        </span>
      </th>
    `;
  }).join("");
}

function compareFilterHelp(drafts) {
  const parts = [];
  if (compareDays > 0) {
    parts.push(`当前只统计最近 ${compareDays} 天内的成交。`);
    const cutoff = Date.now() / 1000 - compareDays * 86400;
    const short = drafts.filter((col) => col.data.hasMore && col.data.from != null && col.data.from > cutoff);
    if (short.length) {
      parts.push(`${short.map((col) => profileName(col.data)).join("、")} 已加载的成交没有覆盖完整的 ${compareDays} 天。`);
    }
  }
  if (compareMin != null && compareMax != null && compareMin >= compareMax) {
    parts.push("左边的数需要小于右边，当前没有成交同时满足这两个条件。");
  } else if (compareMin != null || compareMax != null) {
    parts.push(`只保留${amountPhraseFor(compareMin, compareMax)} 的成交。卖出不计入，等于边界不算。`);
  } else if (!(compareDays > 0)) {
    parts.push("时间和金额会对所有地址一起生效。只填左边表示大于该金额，只填右边表示小于该金额，两个都填表示介于两者之间。等于边界不算，卖出不计入。");
  }
  return parts.join("");
}

function compareScopeLine() {
  const parts = [];
  if (compareDomains.length) parts.push(`当前只看${compareDomains.map((name) => domainLabel(name)).join("、")}。指标对照、共同市场、价格分布和金额分布都只含这些领域。`);
  else parts.push("当前是全部领域。");
  if (compareDays > 0) parts.push(`时间筛选下，只含最近 ${compareDays} 天的成交。`);
  const amountText = amountPhraseFor(compareMin, compareMax);
  if (amountText) parts.push(`金额筛选下，只含${amountText} 的成交。`);
  parts.push("领域分布仍按当前时间和金额范围内的全部领域计算，不随上面选中的领域变化。");
  return parts.join("");
}

function renderCompareFilters(drafts) {
  return `
    <form class="amount-filter" data-compare-filter>
      <div class="filter-line">
        <label for="compare-min-notional">单笔买入</label>
        <input id="compare-min-notional" data-compare-min type="number" min="0" step="any" inputmode="decimal" value="${compareMin == null ? "" : escapeHtml(String(compareMin))}" placeholder="大于">
        <span aria-hidden="true">–</span>
        <input id="compare-max-notional" data-compare-max type="number" min="0" step="any" inputmode="decimal" value="${compareMax == null ? "" : escapeHtml(String(compareMax))}" placeholder="小于" aria-label="小于">
        <span>美元</span>
        <button type="submit">应用</button>
        ${compareMin != null || compareMax != null ? `<button type="button" data-compare-clear>清除</button>` : ""}
      </div>
      <div class="filter-line">
        <span>时间范围</span>
        <div class="filter-picks">
          <button type="button" data-compare-window="" aria-pressed="${compareDays == null ? "true" : "false"}">全部</button>
          ${TIME_WINDOWS.map((days) => `<button type="button" data-compare-window="${days}" aria-pressed="${compareDays === days ? "true" : "false"}">最近${days}天</button>`).join("")}
        </div>
      </div>
      <p>${escapeHtml(compareFilterHelp(drafts))}</p>
    </form>
  `;
}

function renderCompareDomainTabs(names) {
  const chosen = new Set(compareDomains);
  const tabs = [
    `<button type="button" data-compare-domain-all aria-pressed="${compareDomains.length ? "false" : "true"}">全部</button>`,
    ...names.map((name, index) => `<button type="button" data-compare-domain="${index}" aria-pressed="${chosen.has(name) ? "true" : "false"}">${escapeHtml(domainLabel(name))}</button>`),
  ];
  return `<div class="domain-tabs" role="group" aria-label="市场领域">${tabs.join("")}</div>`;
}

function renderMetricTable(drafts, groups) {
  const body = groups.map((group) => {
    const rows = group.rows.map((row) => {
      const values = drafts.map((col) => row.read(col));
      const best = bestIndex(values, row.better);
      const cells = drafts.map((col, index) => {
        const value = values[index];
        const toneValue = row.toneOf ? row.toneOf(value) : value;
        const toneClass = row.tone === "pnl" ? pnlClass(toneValue) : row.tone === "slip" ? slipClass(toneValue) : "";
        const cls = [best === index ? "best" : "", toneClass].filter(Boolean).join(" ");
        const sub = row.sub ? row.sub(col, value) : "";
        return `<td class="${cls}"><span class="compare-main">${escapeHtml(row.text(value, col))}</span>${sub ? `<span class="compare-sub">${escapeHtml(sub)}</span>` : ""}</td>`;
      }).join("");
      return `<tr><th scope="row">${escapeHtml(row.label)}</th>${cells}</tr>`;
    }).join("");
    return `<tr class="compare-group"><th colspan="${drafts.length + 1}">${escapeHtml(group.title)}</th></tr>${rows}`;
  }).join("");
  return `
    <div class="table-wrap compare-wrap">
      <table class="compare-table">
        <thead>
          <tr><th>指标</th>${compareHeads(drafts)}</tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;
}

function slipMetric(label, field, rateField) {
  return {
    label,
    better: "low",
    tone: "slip",
    read: (col) => (col.view.stats.copy?.filled ? col.view.stats.copy[field] : null),
    text: (value) => formatSlip(value),
    sub: (col) => (col.view.stats.copy?.filled ? formatSlipRate(col.view.stats.copy[rateField]) : ""),
  };
}

function compareMetricGroups() {
  return [
    {
      title: "账户",
      rows: [
        {
          label: "注册日期",
          read: () => null,
          text: (_value, col) => (col.data.createdAt ? dayClock.format(col.data.createdAt * 1000) : "—"),
          sub: (col) => {
            const days = elapsedDays(col.data.createdAt);
            return days == null ? "没有查到注册日期" : `距今 ${days.toLocaleString("zh-CN")} 天`;
          },
        },
        {
          label: "活跃天数",
          read: (col) => col.view.stats.performance.activeDays,
          text: (value) => `${Number(value || 0).toLocaleString("zh-CN")} 天`,
        },
        {
          label: "首次成交距今",
          read: () => null,
          text: (_value, col) => {
            const at = col.view.stats.performance.firstTradeAt;
            if (at == null) return "—";
            return formatDuration(Math.max(0, Date.now() / 1000 - at));
          },
        },
        {
          label: "成交笔数",
          read: (col) => col.view.tradeCount,
          text: (value) => Number(value || 0).toLocaleString("zh-CN"),
        },
        {
          label: "市场数",
          read: (col) => col.view.stats.marketCount,
          text: (value) => Number(value || 0).toLocaleString("zh-CN"),
        },
        {
          label: "时间范围",
          read: () => null,
          text: (_value, col) => (col.view.from && col.view.to ? `${clock.format(col.view.from * 1000)} – ${clock.format(col.view.to * 1000)}` : "—"),
          sub: () => "北京时间",
        },
      ],
    },
    {
      title: "买卖",
      rows: [
        {
          label: "买入",
          read: () => null,
          text: (_value, col) => `${col.view.stats.buys.count.toLocaleString("zh-CN")} 笔`,
          sub: (col) => `${shares.format(col.view.stats.buys.shares)} 份 · ${money.format(col.view.stats.buys.usdc)}`,
        },
        {
          label: "卖出",
          read: () => null,
          text: (_value, col) => `${col.view.stats.sells.count.toLocaleString("zh-CN")} 笔`,
          sub: (col) => `${shares.format(col.view.stats.sells.shares)} 份 · ${money.format(col.view.stats.sells.usdc)}`,
        },
        {
          label: "平均买入成本",
          read: (col) => col.view.stats.avgBuyCost,
          text: (value) => (value == null ? "—" : price.format(value)),
        },
        {
          label: "平均买入金额",
          read: (col) => col.view.stats.avgBuyAmount,
          text: (value) => (value == null ? "—" : money.format(value)),
        },
        {
          label: "平均持有时长",
          read: () => null,
          text: (_value, col) => formatDuration(col.view.stats.avgHoldSeconds),
        },
        {
          label: "持有至结算",
          read: (col) => {
            const hold = col.view.stats.holdToSettlement;
            return hold.settled ? hold.qualified / hold.settled : null;
          },
          text: (_value, col) => {
            const hold = col.view.stats.holdToSettlement;
            if (!hold.settled) return "—";
            return `${hold.qualified.toLocaleString("zh-CN")}/${hold.settled.toLocaleString("zh-CN")}`;
          },
          sub: (col) => {
            const hold = col.view.stats.holdToSettlement;
            if (!hold.settled) return "没有已结算市场";
            return percent.format(hold.qualified / hold.settled);
          },
        },
      ],
    },
    {
      title: "盈亏",
      rows: [
        {
          label: "累计盈亏",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.pnl,
          text: (value) => signedMoney(value),
        },
        {
          label: "收益率",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.returnRate,
          text: (value) => (value == null ? "—" : percent.format(value)),
        },
        {
          label: "胜率",
          better: "high",
          read: (col) => {
            const perf = col.view.stats.performance;
            return perf.decided ? perf.wins / perf.decided : null;
          },
          text: (_value, col) => {
            const perf = col.view.stats.performance;
            if (!perf.decided) return "—";
            return `${perf.wins.toLocaleString("zh-CN")}/${perf.decided.toLocaleString("zh-CN")}（${percent.format(perf.wins / perf.decided)}）`;
          },
        },
        {
          label: "已结束市场",
          read: (col) => col.view.stats.performance.decided,
          text: (value) => Number(value || 0).toLocaleString("zh-CN"),
          sub: (col) => `未结束 ${col.view.stats.performance.open.toLocaleString("zh-CN")}`,
        },
        {
          label: "平均盈利",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.avgWin,
          text: (value) => (value == null ? "—" : signedMoney(value)),
          sub: (col) => `${col.view.stats.performance.wins.toLocaleString("zh-CN")} 个盈利市场`,
        },
        {
          label: "平均亏损",
          better: "low",
          tone: "pnl",
          toneOf: (value) => (value == null ? null : -value),
          read: (col) => col.view.stats.performance.avgLoss,
          text: (value) => (value == null ? "—" : signedMoney(-value)),
          sub: (col) => `${col.view.stats.performance.losses.toLocaleString("zh-CN")} 个亏损市场`,
        },
        {
          label: "盈亏比",
          better: "high",
          read: (col) => col.view.stats.performance.payoffRatio,
          text: (value) => formatRatio(value),
        },
        {
          label: "期望值",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.expectancy,
          text: (value) => signedMoney(value),
        },
        {
          label: "夏普",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.sharpe,
          text: (value) => formatRatio(value),
          sub: (col) => `${col.view.stats.performance.sampleDays.toLocaleString("zh-CN")} 个自然日`,
        },
        {
          label: "索提诺",
          better: "high",
          tone: "pnl",
          read: (col) => col.view.stats.performance.sortino,
          text: (value) => formatRatio(value),
          sub: (col) => `${col.view.stats.performance.sampleDays.toLocaleString("zh-CN")} 个自然日`,
        },
        {
          label: "利润因子",
          better: "high",
          read: (col) => col.view.stats.performance.profitFactor,
          text: (value) => formatRatio(value),
          sub: (col) => {
            const perf = col.view.stats.performance;
            return `盈利 ${money.format(perf.grossProfit)} · 亏损 ${money.format(perf.grossLoss)}`;
          },
        },
      ],
    },
    {
      title: "跟单滑点",
      rows: [
        slipMetric("滑点中位数", "median", "medianRate"),
        slipMetric("75 分位", "p75", "p75Rate"),
        slipMetric("90 分位", "p90", "p90Rate"),
        slipMetric("金额加权", "weighted", "weightedRate"),
        {
          label: "跟买 / 跟卖",
          read: () => null,
          text: (_value, col) => {
            const copy = col.view.stats.copy;
            if (!copy?.attempted) return "—";
            const parts = [];
            if (copy.buyCount) parts.push(`买 ${formatSlip(copy.buyMedian)}`);
            if (copy.sellCount) parts.push(`卖 ${formatSlip(copy.sellMedian)}`);
            return parts.join(" · ") || "—";
          },
          sub: (col) => {
            const copy = col.view.stats.copy;
            if (!copy?.attempted) return "";
            const parts = [];
            if (copy.buyCount) parts.push(formatSlipRate(copy.buyMedianRate));
            if (copy.sellCount) parts.push(formatSlipRate(copy.sellMedianRate));
            return parts.join(" · ");
          },
        },
        {
          label: "跟满",
          read: () => null,
          text: (_value, col) => {
            const copy = col.view.stats.copy;
            if (!copy?.attempted) return "—";
            return `${copy.filled.toLocaleString("zh-CN")} 笔`;
          },
          sub: (col) => (col.view.stats.copy?.attempted ? money.format(col.view.stats.copy.filledUsdc) : ""),
        },
        {
          label: "没跟满",
          read: () => null,
          text: (_value, col) => {
            const copy = col.view.stats.copy;
            if (!copy?.attempted) return "—";
            return `${(copy.partial + copy.miss).toLocaleString("zh-CN")} 笔`;
          },
          sub: (col) => {
            const copy = col.view.stats.copy;
            if (!copy?.attempted) return "";
            return money.format(copy.partialUsdc + copy.missUsdc);
          },
        },
        {
          label: "滑点折合",
          better: "low",
          tone: "slip",
          read: (col) => (col.view.stats.copy?.filled ? col.view.stats.copy.cost : null),
          text: (value) => signedMoney(value),
          sub: (col) => {
            const copy = col.view.stats.copy;
            if (!copy?.filled || !(copy.filledUsdc > 0)) return "";
            return `占跟满金额 ${percent.format(copy.cost / copy.filledUsdc)}`;
          },
        },
      ],
    },
  ];
}

function renderDomainCompare(drafts, names) {
  if (!names.length) return `<p class="empty">没有可归类的市场。</p>`;
  const body = names.map((name) => {
    const cells = drafts.map((col) => {
      const item = col.view.full.categories.find((category) => category.name === name);
      if (!item) return "<td>—</td>";
      return `<td><span class="compare-main">${item.count.toLocaleString("zh-CN")}</span><span class="compare-sub">${percent.format(item.share)} · ${escapeHtml(formatWinRate(item))}</span></td>`;
    }).join("");
    return `<tr><th scope="row">${escapeHtml(domainLabel(name))}</th>${cells}</tr>`;
  }).join("");
  return `
    <div class="table-wrap compare-wrap">
      <table class="compare-table">
        <thead><tr><th>领域</th>${compareHeads(drafts)}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;
}

function renderBucketCompare(drafts, pick, cell) {
  const series = drafts.map((col) => pick(col) || []);
  const length = Math.max(0, ...series.map((rows) => rows.length));
  if (!length) return `<p class="empty">没有可对比的分布。</p>`;
  const body = Array.from({ length }, (_item, index) => {
    const label = series.find((rows) => rows[index]?.label)?.[index]?.label || "";
    const cells = series.map((rows) => `<td>${cell(rows[index])}</td>`).join("");
    return `<tr><th scope="row">${escapeHtml(label)}</th>${cells}</tr>`;
  }).join("");
  return `
    <div class="table-wrap compare-wrap">
      <table class="compare-table">
        <thead><tr><th>区间</th>${compareHeads(drafts)}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;
}

function priceCompareCell(row) {
  if (!row?.count) return "—";
  const avg = row.avgPrice == null ? "—" : price.format(row.avgPrice);
  return `<span class="compare-main">${percent.format(row.share)}</span><span class="compare-sub">${money.format(row.usdc)} · 均价 ${avg} · ${escapeHtml(formatBucketWin(row))} · 期望 ${escapeHtml(formatExpectation(row.expectation))}</span>`;
}

function amountCompareCell(row) {
  if (!row?.count) return "—";
  const avg = row.avgAmount == null ? "—" : money.format(row.avgAmount);
  return `<span class="compare-main">${percent.format(row.share)}</span><span class="compare-sub">${moneyWhole.format(row.from)}–${moneyWhole.format(row.to)} · 均额 ${avg} · ${row.count.toLocaleString("zh-CN")} · ${escapeHtml(formatBucketWin(row))}</span>`;
}

function renderCompareWarnings(drafts) {
  const items = drafts.flatMap((col) => (col.data.warnings || []).map((item) => `${profileName(col.data)}：${item}`));
  if (!items.length) return "";
  return `<ul class="warnings">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function unionDomainNames(drafts) {
  const counts = new Map();
  for (const col of drafts) {
    for (const category of col.view.full.categories) {
      counts.set(category.name, (counts.get(category.name) || 0) + category.count);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), "zh-CN"))
    .map(([name]) => name);
}

function overlapPercent(value) {
  return value == null ? "—" : percent.format(value);
}

function shareCount(part, whole, ratio) {
  if (!whole) return "—";
  return `${part.toLocaleString("zh-CN")}/${whole.toLocaleString("zh-CN")}（${percent.format(ratio)}）`;
}

function shareMoney(part, whole, ratio) {
  if (!(whole > 0)) return "—";
  return `${money.format(part)} / ${money.format(whole)}（${percent.format(ratio)}）`;
}

function renderSharedMarkets(drafts) {
  const books = drafts.map((col) => marketActivity(scopedTrades(col.data, compareDomains, compareDays, compareMin, compareMax)));
  const pairs = [];
  for (let left = 0; left < drafts.length; left += 1) {
    for (let right = left + 1; right < drafts.length; right += 1) {
      pairs.push({
        left: drafts[left],
        right: drafts[right],
        overlap: sharedMarketOverlap(books[left], books[right]),
      });
    }
  }
  const blocks = pairs.map((pair) => {
    const overlap = pair.overlap;
    const heading = pairs.length > 1
      ? `<h4>${escapeHtml(profileName(pair.left.data))} × ${escapeHtml(profileName(pair.right.data))}</h4>`
      : "";
    return `
      <div class="overlap-pair">
        ${heading}
        <div class="split">
          <div>
            <span class="label">市场数量</span>
            <strong class="num hero">${overlapPercent(overlap.countShare)}</strong>
            <p class="muted">${overlap.unionCount ? `${overlap.sharedCount.toLocaleString("zh-CN")} / ${overlap.unionCount.toLocaleString("zh-CN")} 个市场` : "两边都没有市场"}</p>
          </div>
          <div>
            <span class="label">交易金额</span>
            <strong class="num hero">${overlapPercent(overlap.amountShare)}</strong>
            <p class="muted">${overlap.totalNotional > 0 ? `${money.format(overlap.sharedNotional)} / ${money.format(overlap.totalNotional)}` : "两边都没有成交额"}</p>
          </div>
        </div>
        <ul class="fine">
          <li>${escapeHtml(profileName(pair.left.data))}：市场 ${shareCount(overlap.sharedCount, overlap.leftCount, overlap.leftCountShare)}，成交额 ${shareMoney(overlap.leftSharedNotional, overlap.leftNotional, overlap.leftAmountShare)}</li>
          <li>${escapeHtml(profileName(pair.right.data))}：市场 ${shareCount(overlap.sharedCount, overlap.rightCount, overlap.rightCountShare)}，成交额 ${shareMoney(overlap.rightSharedNotional, overlap.rightNotional, overlap.rightAmountShare)}</li>
        </ul>
      </div>
    `;
  }).join("");
  return `
    <section class="panel" id="shared-markets">
      <header>
        <h3>共同市场</h3>
        <p>两个地址都有成交，才算共同交易过这个市场。上面两个比例的分母是两边合在一起：市场数先去掉重复，成交额是两边的全部成交额相加。成交额按当前筛选里的每一笔计算，价格 × 份额，买入和卖出都计入。下面两行把分母换成每个地址自己的市场数和成交额。</p>
      </header>
      ${blocks}
    </section>
  `;
}

function renderCompare(drafts, scroll) {
  compareReport.hidden = mode !== "compare";
  compareReport.innerHTML = `
    <section class="summary compare-summary">
      <div>
        <p class="kicker">地址对比 · ${drafts.length} 个地址</p>
        <h2>${drafts.map((col) => escapeHtml(profileName(col.data))).join("、")}</h2>
        <ul class="compare-people">
          ${drafts.map((col, index) => `
            <li>
              <span class="compare-swatch" style="background:${COMPARE_TONES[index % COMPARE_TONES.length]}"></span>
              <a href="https://polymarket.com/profile/${col.data.address}" target="_blank" rel="noreferrer">${escapeHtml(profileName(col.data))}</a>
              <span class="muted">${escapeHtml(shortAddress(col.data.address))}</span>
              <span class="muted">${col.data.fromCache ? "本地缓存" : "刚刚获取"}</span>
              <button type="button" data-open-address="${escapeHtml(col.data.address)}">查看画像</button>
            </li>
          `).join("")}
        </ul>
        <div class="cache-line">
          <p>每个地址单独统计最近 5,000 笔。底色标出同一行里更好的数字。</p>
          <button type="button" data-compare-refresh>全部重新获取</button>
        </div>
      </div>
    </section>
    ${renderCompareFilters(drafts)}
    ${renderCompareDomainTabs(compareDomainNames)}
    <p class="scope-line">${escapeHtml(compareScopeLine())}</p>
    <section class="panel">
      <header>
        <h3>指标对照</h3>
        <p>底色只标在方向明确、而且没有打平的那一格。累计盈亏、收益率、胜率、平均盈利、盈亏比、期望值、夏普、索提诺和利润因子取更高；平均亏损取亏得更少；跟单滑点取更低，正数表示跟得更差。只有一个地址有数字时不标。注册日期不随领域、时间和金额变化。</p>
      </header>
      ${renderMetricTable(drafts, compareMetricGroups())}
    </section>
    ${renderSharedMarkets(drafts)}
    <section class="panel">
      <header>
        <h3>领域分布</h3>
        <p>主数字是该领域的市场数，下面是占该地址市场数的比例和胜率。这一表不跟随上面选中的领域收窄。</p>
      </header>
      ${renderDomainCompare(drafts, compareDomainNames)}
    </section>
    <section class="panel">
      <header>
        <h3>买入价格分布</h3>
        <p>主数字是该价格带占这个地址买入金额的比例。下面是金额、均价、胜率和期望。分档口径与单个地址相同。</p>
      </header>
      ${renderBucketCompare(drafts, (col) => col.view.stats.priceBuckets, priceCompareCell)}
    </section>
    <section class="panel">
      <header>
        <h3>买入金额分布</h3>
        <p>主数字是该档占这一张表的市场数或笔数。金额范围按每个地址自己的最大买入分成五档，所以同一档的美元区间可以不同。</p>
      </header>
      <div class="amount-block">
        <h4>按市场</h4>
        ${renderBucketCompare(drafts, (col) => col.view.stats.amountBuckets?.markets, amountCompareCell)}
      </div>
      <div class="amount-block">
        <h4>按交易</h4>
        ${renderBucketCompare(drafts, (col) => col.view.stats.amountBuckets?.trades, amountCompareCell)}
      </div>
    </section>
    ${renderCompareWarnings(drafts)}
    <details class="notes">
      <summary>对比口径</summary>
      <ol>
        <li>每个地址单独取最近 5,000 笔成交，口径与单个地址画像相同。地址之间不会合并，也不会互相占用跟单滑点里的成交。</li>
        <li>时间和单笔买入筛选对所有地址一起生效。领域可以多选；选中后，指标对照、共同市场、价格分布和金额分布只重算这些领域。领域分布本身仍列出当前时间和金额范围内的全部领域。</li>
        <li>共同市场只算两个地址都成交过的市场。市场数量占比 = 共同市场数 ÷ 两边合起来的市场数。交易金额占比 = 两边在共同市场上的成交额 ÷ 两边的全部成交额。每个地址自己的占比，分母换成这个地址自己的市场数和成交额。</li>
        <li>点「查看画像」回到该地址的完整明细，包括成交列表和前十名市场。</li>
        <li>再次对比同一个地址时，优先使用这个浏览器里的缓存。要更新，点「全部重新获取」。</li>
      </ol>
    </details>
  `;
  if (scroll && mode === "compare") compareReport.scrollIntoView({ behavior: "smooth", block: "start" });
}

function paintCompare(scroll) {
  if (!compareLoaded.length) return;
  const savedY = window.scrollY;
  const draftFor = () => compareLoaded.map((item) => ({
    data: item.data,
    view: scopedView(item.data, item.stats, compareDomains, compareDays, compareMin, compareMax),
  }));
  let drafts = draftFor();
  const available = new Set();
  for (const col of drafts) {
    for (const category of col.view.full.categories) available.add(category.name);
  }
  const kept = compareDomains.filter((name) => available.has(name));
  if (kept.length !== compareDomains.length) {
    compareDomains = kept;
    drafts = draftFor();
  }
  compareDomainNames = unionDomainNames(drafts);
  renderCompare(drafts, scroll);
  if (!scroll) window.scrollTo(0, savedY);
}

async function runCompare(rawList, options = {}) {
  const seen = new Set();
  const addresses = [];
  for (const raw of rawList) {
    const text = String(raw ?? "").trim();
    if (!text) {
      showStatus("还有地址空着。填上，或移除多余的格子。", true);
      return;
    }
    const address = parseAddress(text);
    if (!address) {
      showStatus("有地址无法识别。请输入 0x 地址，或带有 0x 地址的主页链接。", true);
      return;
    }
    if (seen.has(address)) {
      showStatus("有重复地址。每个地址保留一个即可。", true);
      return;
    }
    seen.add(address);
    addresses.push(address);
  }
  if (addresses.length < 2) {
    showStatus("至少需要两个不同的地址。", true);
    return;
  }
  if (addresses.length > COMPARE_MAX) {
    showStatus(`最多对比 ${COMPARE_MAX} 个地址。`, true);
    return;
  }

  const previous = controller;
  controller = new AbortController();
  previous?.abort();
  const signal = controller.signal;
  setBusy(true);
  compareReport.hidden = true;
  try {
    const loaded = [];
    for (let index = 0; index < addresses.length; index += 1) {
      const address = addresses[index];
      const label = `${index + 1}/${addresses.length} ${shortAddress(address)}`;
      showStatus(options.refresh ? `正在重新获取 ${label}…` : `正在读取 ${label}…`);
      let data;
      try {
        data = await loadReport(address, (message) => showStatus(`${label} · ${message}`), signal, options);
      } catch (error) {
        if (signal.aborted || error?.name === "AbortError") throw error;
        throw new Error(`${shortAddress(address)}：${error?.message || "读取失败"}`);
      }
      if (signal.aborted) return;
      showStatus(`${label} · 正在计算…`);
      loaded.push({ data, stats: computeReport(data.trades, data.marketInfo) });
    }
    if (signal.aborted) return;
    compareLoaded = loaded;
    if (!options.keepFilters) {
      compareDays = null;
      compareMin = null;
      compareMax = null;
      compareDomains = [];
    }
    showStatus("");
    paintCompare(true);
  } catch (error) {
    if (signal.aborted || error?.name === "AbortError") {
      if (controller?.signal === signal) showStatus("已取消。");
      return;
    }
    compareReport.hidden = true;
    showStatus(error?.message || "对比失败，请稍后重试。", true);
  } finally {
    if (controller?.signal === signal) setBusy(false);
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

async function analyze(raw, options = {}) {
  const address = parseAddress(raw);
  if (!address) {
    report.hidden = true;
    showStatus("请输入 Polymarket 地址，或带有 0x 地址的主页链接。", true);
    return;
  }
  const keepDomains = options.refresh && currentData?.address === address ? selectedDomains : [];
  const keepMin = options.refresh && currentData?.address === address ? minNotional : null;
  const keepMax = options.refresh && currentData?.address === address ? maxNotional : null;
  const keepWindow = options.refresh && currentData?.address === address ? windowDays : null;
  const keepPrices = options.refresh && currentData?.address === address ? selectedPriceIndexes : [];
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  setBusy(true);
  report.hidden = true;
  showStatus(options.refresh ? "正在重新获取…" : "正在读取…");
  try {
    const loaded = await loadReport(address, (message) => showStatus(message), signal, options);
    if (signal.aborted) return;
    showStatus("正在计算…");
    currentData = loaded;
    fullStats = computeReport(loaded.trades, loaded.marketInfo);
    const available = new Set(fullStats.categories.map((item) => item.name));
    selectedDomains = keepDomains.filter((name) => available.has(name));
    minNotional = keepMin;
    maxNotional = keepMax;
    windowDays = keepWindow;
    selectedPriceIndexes = keepPrices;
    showStatus("");
    showView(true);
  } catch (error) {
    if (signal.aborted || error?.name === "AbortError") {
      if (controller?.signal === signal) showStatus("已取消。");
      return;
    }
    report.hidden = true;
    showStatus(error?.message || "分析失败，请稍后重试。", true);
  } finally {
    if (controller?.signal === signal) setBusy(false);
  }
}

report.addEventListener("submit", (event) => {
  if (event.target.closest("[data-copy-capital]")) {
    event.preventDefault();
    return;
  }
  if (!event.target.closest("[data-amount-filter]")) return;
  event.preventDefault();
  applyMinNotional();
});

report.addEventListener("input", (event) => {
  if (event.target.closest("[data-copy-ratio]")) copyRatioInput = event.target.value;
  else if (event.target.closest("[data-copy-min]")) copySkipInput = event.target.value;
  else return;
  const host = report.querySelector("#copy-capital-result");
  if (!host || !currentData) return;
  host.innerHTML = copyCapitalResult(currentData, selectedDomains);
});

report.addEventListener("click", (event) => {
  const hint = event.target.closest("button.hint");
  if (hint) {
    const open = hint.getAttribute("aria-expanded") === "true";
    report.querySelectorAll("button.hint[aria-expanded='true']").forEach((node) => node.setAttribute("aria-expanded", "false"));
    if (!open) hint.setAttribute("aria-expanded", "true");
    return;
  }
  report.querySelectorAll("button.hint[aria-expanded='true']").forEach((node) => node.setAttribute("aria-expanded", "false"));
  const priceButton = event.target.closest("button[data-price-index]");
  if (priceButton) {
    const index = Number(priceButton.dataset.priceIndex);
    if (!Number.isInteger(index)) return;
    const next = new Set(selectedPriceIndexes);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    selectedPriceIndexes = [...next].sort((a, b) => a - b);
    paintPriceBands();
    return;
  }
  if (event.target.closest("[data-price-clear]")) {
    selectedPriceIndexes = [];
    paintPriceBands();
    return;
  }
  if (event.target.closest("[data-clear-min]")) {
    minNotional = null;
    maxNotional = null;
    showView(false);
    return;
  }
  const windowButton = event.target.closest("button[data-window-days]");
  if (windowButton) {
    const next = windowButton.dataset.windowDays ? Number(windowButton.dataset.windowDays) : null;
    if (next !== windowDays) {
      windowDays = next;
      showView(false);
    }
    return;
  }
  if (event.target.closest("[data-domain-all]")) {
    if (selectedDomains.length) {
      selectedDomains = [];
      showView(false);
    }
    return;
  }
  const domainButton = event.target.closest("button[data-domain-index]");
  if (domainButton) {
    const name = currentCategories[Number(domainButton.dataset.domainIndex)]?.name;
    if (name === undefined) return;
    const next = new Set(selectedDomains);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    selectedDomains = currentCategories.filter((item) => next.has(item.name)).map((item) => item.name);
    showView(false);
    return;
  }
  if (event.target.closest("[data-refresh]")) {
    analyze(input.value, { refresh: true });
    return;
  }
  const rankPanel = event.target.closest(".rank-panel");
  if (rankPanel) {
    const openButton = event.target.closest("button[data-open-rank]");
    if (openButton) {
      const id = openButton.getAttribute("data-open-rank");
      const same = rankPanel.dataset.openId === id;
      rankPanel.dataset.openId = same ? "" : id;
      rankPanel.dataset.tradeIndex = "0";
      paintRank(rankPanel);
      if (!same) rankPanel.querySelector(".market-trades")?.scrollIntoView({ block: "nearest" });
      return;
    }
    const pageButton = event.target.closest("button[data-rank-page]");
    if (pageButton && !pageButton.disabled) {
      rankPanel.dataset.tradeIndex = pageButton.dataset.rankPage;
      paintRank(rankPanel);
      rankPanel.querySelector(".market-trades")?.scrollIntoView({ block: "nearest" });
    }
    return;
  }
  const details = event.target.closest("details.fold");
  if (!details) return;
  const viewButton = event.target.closest("button[data-view]");
  if (viewButton) {
    details.dataset.mode = viewButton.dataset.view;
    details.dataset.openId = "";
    details.dataset.tradeIndex = "0";
    paintDetail(details);
    return;
  }
  const timeButton = event.target.closest("button[data-time-page]");
  if (timeButton && !timeButton.disabled) {
    details.dataset.timeIndex = timeButton.dataset.timePage;
    paintDetail(details, { scroll: true });
    return;
  }
  const marketButton = event.target.closest("button[data-market-page]");
  if (marketButton && !marketButton.disabled) {
    details.dataset.marketIndex = marketButton.dataset.marketPage;
    paintDetail(details, { scroll: true });
    return;
  }
  const tradeButton = event.target.closest("button[data-trade-page]");
  if (tradeButton && !tradeButton.disabled) {
    details.dataset.tradeIndex = tradeButton.dataset.tradePage;
    paintDetail(details);
    details.querySelector(".market-trades")?.scrollIntoView({ block: "nearest" });
    return;
  }
  const openButton = event.target.closest("button[data-open-market]");
  if (openButton) {
    const id = openButton.getAttribute("data-open-market");
    const same = details.dataset.openId === id;
    details.dataset.openId = same ? "" : id;
    details.dataset.tradeIndex = "0";
    paintDetail(details);
    if (!same) details.querySelector(".market-trades")?.scrollIntoView({ block: "nearest" });
  }
});

report.addEventListener("toggle", (event) => {
  const details = event.target;
  if (!details.classList?.contains("fold") || !details.open) return;
  paintDetail(details);
}, true);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  analyze(input.value);
});

cancel.addEventListener("click", () => controller?.abort());
example.addEventListener("click", () => {
  input.value = EXAMPLE_ADDRESS;
  analyze(input.value);
});

modeSingle.addEventListener("click", () => setMode("single"));
modeCompare.addEventListener("click", () => setMode("compare"));

compareForm.addEventListener("submit", (event) => {
  event.preventDefault();
  runCompare(readCompareInputs());
});

compareAdd.addEventListener("click", () => {
  const values = readCompareInputs();
  if (values.length >= COMPARE_MAX) return;
  values.push("");
  renderCompareSlots(values);
  compareSlots.querySelectorAll("input")[values.length - 1]?.focus();
});

compareSlots.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-slot]");
  if (!button) return;
  const values = readCompareInputs();
  values.splice(Number(button.dataset.removeSlot), 1);
  renderCompareSlots(values);
});

compareExample.addEventListener("click", () => {
  const inputs = [...compareSlots.querySelectorAll("input")];
  const existing = new Set(inputs.map((node) => parseAddress(node.value)).filter(Boolean));
  if (existing.has(EXAMPLE_ADDRESS)) {
    showStatus("示例地址已经在列表里。再找一个不同的地址。");
    return;
  }
  const empty = inputs.find((node) => !node.value.trim());
  if (empty) {
    empty.value = EXAMPLE_ADDRESS;
    empty.focus();
    return;
  }
  if (inputs.length >= COMPARE_MAX) return;
  renderCompareSlots([...inputs.map((node) => node.value), EXAMPLE_ADDRESS]);
});

compareCancel.addEventListener("click", () => controller?.abort());

compareReport.addEventListener("submit", (event) => {
  if (!event.target.closest("[data-compare-filter]")) return;
  event.preventDefault();
  const nextMin = readBound(compareReport, "[data-compare-min]");
  const nextMax = readBound(compareReport, "[data-compare-max]");
  if (nextMin === undefined || nextMax === undefined) return;
  compareMin = nextMin;
  compareMax = nextMax;
  paintCompare(false);
});

compareReport.addEventListener("click", (event) => {
  const open = event.target.closest("[data-open-address]");
  if (open) {
    openAddress(open.getAttribute("data-open-address"));
    return;
  }
  if (event.target.closest("[data-compare-refresh]")) {
    runCompare(compareLoaded.map((item) => item.data.address), { refresh: true, keepFilters: true });
    return;
  }
  if (event.target.closest("[data-compare-clear]")) {
    compareMin = null;
    compareMax = null;
    paintCompare(false);
    return;
  }
  const windowButton = event.target.closest("button[data-compare-window]");
  if (windowButton) {
    const next = windowButton.dataset.compareWindow ? Number(windowButton.dataset.compareWindow) : null;
    if (next !== compareDays) {
      compareDays = next;
      paintCompare(false);
    }
    return;
  }
  if (event.target.closest("[data-compare-domain-all]")) {
    if (compareDomains.length) {
      compareDomains = [];
      paintCompare(false);
    }
    return;
  }
  const domainButton = event.target.closest("button[data-compare-domain]");
  if (!domainButton) return;
  const name = compareDomainNames[Number(domainButton.dataset.compareDomain)];
  if (name === undefined) return;
  const next = new Set(compareDomains);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  compareDomains = compareDomainNames.filter((item) => next.has(item));
  paintCompare(false);
});

if (location.protocol === "file:") {
  showStatus("请先运行 node server.js，再打开 http://127.0.0.1:3780 。不要直接双击这个文件。", true);
} else {
  const params = new URLSearchParams(location.search);
  const comparePreset = params.get("compare");
  if (comparePreset) {
    const parts = comparePreset.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean).slice(0, COMPARE_MAX);
    compareSlotsReady = true;
    renderCompareSlots(parts);
    setMode("compare");
    if (parts.length >= 2) runCompare(parts);
  } else {
    const preset = params.get("address");
    if (preset) {
      input.value = preset;
      analyze(preset);
    }
  }
}
