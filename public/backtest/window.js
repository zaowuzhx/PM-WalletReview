const CAT_LABEL = {
  elections: "选举",
  tweets_mentions: "推文 / 提及",
  geopolitics: "地缘",
  other: "其他政治",
  recurring: "重复性日程",
};

const POLITICS = new Set(["elections", "tweets_mentions", "geopolitics", "other", "recurring"]);
const ORDER_PAGE_SIZE = 20;
const MAX_DAYS = 14;

const $ = (id) => document.getElementById(id);
let DATA = null;
let orderPage = 1;
let orderFilter = "all";
let exportOrders = [];
let loadedQuery = "";
let loadingQuotes = false;

function csvCell(value) {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function downloadOrders(orders) {
  const header = ["结算", "市场", "链接", "答案", "结束前", "买入时间", "买入价", "出场", "净盈亏", "市场成交额"];
  const lines = [header.join(",")];
  for (const t of orders) {
    lines.push([
      dayKey(t.closed),
      t.q,
      t.u || "",
      t.outcome,
      t.day,
      timeKey(t.entry),
      t.price.toFixed(3),
      t.exitLabel,
      Number(t.net).toFixed(2),
      Math.round(t.v),
    ].map(csvCell).join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  const name = orderFilter === "win" ? "盈利" : orderFilter === "loss" ? "亏损" : "全部";
  link.href = URL.createObjectURL(blob);
  link.download = `订单-${name}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}
let exitMode = "hold";

function money(n) {
  const v = Math.round(n);
  const text = Math.abs(v).toLocaleString("zh-CN");
  if (v > 0) return `+${text}`;
  if (v < 0) return `-${text}`;
  return "0";
}

function dollars(n) {
  return Math.round(n).toLocaleString("zh-CN");
}

function pct(n) {
  if (!Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(1)}%`;
}

function cls(n) {
  return n > 0.5 ? "pos" : n < -0.5 ? "neg" : "";
}

function dayKey(ts) {
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

function timeKey(ts) {
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function monthKey(ts) {
  return new Date(ts * 1000).toISOString().slice(0, 7);
}

function parseBankrolls(text) {
  return text
    .split(/[,，\s]+/)
    .map((x) => Number(x))
    .filter((x) => Number.isFinite(x) && x > 0);
}

function firstAbove(series, dayFar, dayNear, threshold) {
  for (let day = dayFar; day >= dayNear; day -= 1) {
    const points = series[String(day)];
    if (!points) continue;
    for (const point of points) {
      if (point[0] > threshold) return { price: point[0], tick: point[1], day };
    }
  }
  return null;
}

function firstProfit(series, buyDay, buyTick, buyPrice, pct) {
  const threshold = buyPrice * (1 + pct / 100);
  const days = Object.keys(series)
    .map(Number)
    .filter((day) => day >= 1 && day <= buyDay)
    .sort((a, b) => b - a);
  for (const day of days) {
    for (const point of series[String(day)]) {
      if (point[1] <= buyTick) continue;
      if (point[0] > threshold) return { price: point[0], tick: point[1], day };
    }
  }
  return null;
}

function firstInBandAfter(points, lo, hi, afterTick) {
  if (!points) return null;
  for (const point of points) {
    if (point[1] <= afterTick) continue;
    if (point[0] > lo && point[0] < hi) return { price: point[0], tick: point[1] };
  }
  return null;
}

function hasWindow(series, dayFar, dayNear) {
  for (let day = dayNear; day <= dayFar; day += 1) {
    if (series[String(day)] && series[String(day)].length) return true;
  }
  return false;
}

function readParams() {
  const dayA = Math.round(Number($("day-from").value));
  const dayB = Math.round(Number($("day-to").value));
  const dayFar = Math.max(dayA, dayB);
  const dayNear = Math.min(dayA, dayB);
  const threshold = Number($("threshold").value);
  const stake = Number($("stake").value);
  const minVol = Number($("volume").value) || 0;
  const from = $("from").value;
  const to = $("to").value;
  const selling = exitMode === "exit";
  const profitExit = selling && $("sell-mode").value === "profit";
  const profitPct = Number($("profit-pct").value);
  const sellDays = Math.round(Number($("sell-days").value));
  const sellLo = Number($("sell-lo").value);
  const sellHi = Number($("sell-hi").value);
  if (!(dayFar >= 1 && dayNear >= 1 && dayFar <= MAX_DAYS && dayNear <= MAX_DAYS)) {
    return { error: `结束前天数要在 1 到 ${MAX_DAYS} 之间，两头都包含。本地价格只覆盖到结算前 ${MAX_DAYS} 天。` };
  }
  if (!(threshold >= 0 && threshold < 1)) return { error: "价格阈值要在 0 到 1 之间，且小于 1。" };
  if (!(stake > 0)) return { error: "每笔金额要大于 0。" };
  if (from && to && from > to) return { error: "开始日不能晚于结束日。" };
  if (profitExit && !(profitPct >= 0)) return { error: "盈利百分比要大于或等于 0。" };
  if (selling && !profitExit && !(sellDays >= 1 && sellDays <= MAX_DAYS)) {
    return { error: `卖出的结算前天数要在 1 到 ${MAX_DAYS} 之间。` };
  }
  if (selling && !profitExit && !(sellLo < sellHi)) return { error: "卖出价格区间填得不对。" };
  return {
    dayFar,
    dayNear,
    threshold,
    stake,
    minVol,
    from,
    to,
    cat: $("category").value,
    feesOn: $("fees").checked,
    selling,
    profitExit,
    profitPct,
    sellDays,
    sellLo,
    sellHi,
  };
}

function selectTrades(params) {
  const trades = [];
  let covered = 0;
  let soldCount = 0;
  for (const market of DATA.markets) {
    if (params.cat === "all" ? !POLITICS.has(market.c) : market.c !== params.cat) continue;
    if (market.v < params.minVol) continue;
    const closedDay = dayKey(market.t);
    if (params.from && closedDay < params.from) continue;
    if (params.to && closedDay > params.to) continue;
    const inWindow = market.o.some((leg) => hasWindow(leg[2], params.dayFar, params.dayNear));
    if (!inWindow) continue;
    covered += 1;
    for (const [name, settle, series] of market.o) {
      const hit = firstAbove(series, params.dayFar, params.dayNear, params.threshold);
      if (!hit) continue;
      const shares = params.stake / hit.price;
      const entryFee = params.feesOn ? params.stake * market.f * (1 - hit.price) : 0;
      let sold = false;
      let exitFee = 0;
      let exitAt = market.t;
      let exitLabel = "持有到结算";
      let payout = shares * settle;
      if (params.selling) {
        const sellPoint = params.profitExit
          ? firstProfit(series, hit.day, hit.tick, hit.price, params.profitPct)
          : firstInBandAfter(series[String(params.sellDays)], params.sellLo, params.sellHi, hit.tick);
        if (sellPoint) {
          sold = true;
          soldCount += 1;
          exitAt = sellPoint.tick;
          exitFee = params.feesOn ? shares * market.f * sellPoint.price * (1 - sellPoint.price) : 0;
          payout = shares * sellPoint.price;
          exitLabel = `提前卖出 ${sellPoint.price.toFixed(3)}`;
        }
      }
      const gross = payout - params.stake;
      const net = gross - entryFee - exitFee;
      trades.push({
        q: market.q,
        u: market.u || "",
        c: market.c,
        v: market.v,
        closed: market.t,
        entry: hit.tick,
        exitAt,
        day: hit.day,
        outcome: name,
        price: hit.price,
        settle,
        sold,
        exitLabel,
        won: params.selling ? net > 0 : settle >= 0.99,
        stake: params.stake,
        entryFee,
        fee: entryFee + exitFee,
        cashBack: payout - exitFee,
        gross,
        net,
      });
    }
  }
  return { trades, covered, soldCount };
}

function simulate(trades, bankroll) {
  const events = [];
  trades.forEach((row, i) => {
    events.push({ t: row.entry, kind: 1, vol: -row.v, i, row });
    events.push({ t: row.exitAt, kind: 0, vol: 0, i, row });
  });
  events.sort((a, b) => a.t - b.t || a.kind - b.kind || a.vol - b.vol || a.i - b.i);
  let cash = bankroll;
  const locked = new Map();
  const takenRows = [];
  let wins = 0;
  let losses = 0;
  for (const ev of events) {
    if (ev.kind === 0) {
      const payout = locked.get(ev.row);
      if (payout === undefined) continue;
      locked.delete(ev.row);
      cash += payout;
      continue;
    }
    const cost = ev.row.stake + ev.row.entryFee;
    if (cash < cost) continue;
    cash -= cost;
    locked.set(ev.row, ev.row.cashBack);
    takenRows.push(ev.row);
    if (ev.row.won) wins += 1;
    else losses += 1;
  }
  return {
    start: bankroll,
    final: cash,
    profit: cash - bankroll,
    taken: takenRows.length,
    skipped: trades.length - takenRows.length,
    wins,
    losses,
    takenRows,
  };
}

function capitalUse(trades, fromIso, toIso) {
  if (!trades.length || !fromIso || !toIso) return null;
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`) + 86400000;
  if (!(toMs > fromMs)) return null;

  const events = [];
  for (const row of trades) {
    const cost = row.stake + (row.entryFee || 0);
    const entry = row.entry * 1000;
    const exit = row.exitAt * 1000;
    if (!(exit > entry) || !(cost > 0)) continue;
    events.push({ t: entry, d: cost });
    events.push({ t: exit, d: -cost });
  }
  events.sort((a, b) => a.t - b.t || a.d - b.d);

  const months = [];
  let y = new Date(fromMs).getUTCFullYear();
  let m = new Date(fromMs).getUTCMonth();
  const last = new Date(toMs - 1);
  const endY = last.getUTCFullYear();
  const endM = last.getUTCMonth();
  while (y < endY || (y === endY && m <= endM)) {
    months.push({
      lo: Math.max(Date.UTC(y, m, 1), fromMs),
      hi: Math.min(Date.UTC(y, m + 1, 1), toMs),
      integral: 0,
    });
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }

  const cuts = new Set([fromMs, toMs]);
  for (const ev of events) {
    if (ev.t > fromMs && ev.t < toMs) cuts.add(ev.t);
  }
  for (const month of months) {
    if (month.lo > fromMs && month.lo < toMs) cuts.add(month.lo);
    if (month.hi > fromMs && month.hi < toMs) cuts.add(month.hi);
  }
  const points = [...cuts].sort((a, b) => a - b);

  let open = 0;
  let ei = 0;
  while (ei < events.length && events[ei].t <= fromMs) {
    open += events[ei].d;
    ei += 1;
  }
  let peak = Math.max(0, open);

  for (let p = 0; p < points.length - 1; p += 1) {
    const t0 = points[p];
    const t1 = points[p + 1];
    const level = Math.max(0, open);
    if (level > peak) peak = level;
    if (level > 0) {
      for (const month of months) {
        const lo = Math.max(month.lo, t0);
        const hi = Math.min(month.hi, t1);
        if (hi > lo) month.integral += level * (hi - lo);
      }
    }
    while (ei < events.length && events[ei].t === t1 && t1 < toMs) {
      open += events[ei].d;
      ei += 1;
    }
  }

  const active = months.filter((month) => month.integral > 0);
  const used = active.length ? active : months;
  let sum = 0;
  for (const month of used) {
    const dur = month.hi - month.lo;
    sum += dur > 0 ? month.integral / dur : 0;
  }
  return {
    peak,
    monthlyAvg: used.length ? sum / used.length : 0,
    months: used.length,
  };
}

function peakOpen(trades) {
  const events = [];
  for (const row of trades) {
    events.push([row.entry, 1]);
    events.push([row.exitAt, -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let open = 0;
  let peak = 0;
  for (const [, delta] of events) {
    open += delta;
    if (open > peak) peak = open;
  }
  return peak;
}

function fillTable(table, rows) {
  const body = table.querySelector("tbody");
  body.replaceChildren();
  for (const cells of rows) {
    const tr = document.createElement("tr");
    cells.forEach((cell, i) => {
      const td = document.createElement("td");
      if (i === 0) td.className = "left";
      if (cell && cell.href) {
        const link = document.createElement("a");
        link.href = cell.href;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = cell.text;
        td.appendChild(link);
        td.classList.add("left");
      } else if (cell && cell.html !== undefined) {
        td.textContent = cell.html;
        if (cell.cls) td.classList.add(cell.cls);
      } else {
        td.textContent = cell;
      }
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
}

function rangeLine(params) {
  const from = params.from || "最早";
  const to = params.to || "最晚";
  const catLabel = params.cat === "all" ? "全部政治" : CAT_LABEL[params.cat] || params.cat;
  const fee = params.feesOn ? "含吃单手续费" : "不含手续费";
  const buy = `结束前 ${params.dayFar} 天（含）到结束前 ${params.dayNear} 天（含），按时间从早到晚看，大约每小时一个。某个筹码第一次高于 ${params.threshold}（${Math.round(params.threshold * 100)}%）就买入 ${params.stake} 美元，每个筹码只买一次。`;
  let sell = "然后持有到结算。";
  if (params.selling && params.profitExit) {
    sell = `买入之后继续往后看，卖出价比买入价高出 ${params.profitPct}% 的最早一个点卖出，否则持有到结算。涨幅按价格算，手续费只进盈亏、不进卖出条件。`;
  } else if (params.selling) {
    sell = `结算前 ${params.sellDays} 天当天，买入之后的价格里，大于 ${params.sellLo}、小于 ${params.sellHi} 的最早一个点卖出，否则持有到结算。`;
  }
  return `结算日 ${from} 至 ${to}，含首尾，按 UTC。${catLabel}，市场累计成交额不低于 ${params.minVol.toLocaleString("zh-CN")} 美元。${buy}${sell}${fee}。`;
}

function render() {
  if (!DATA) {
    $("note").textContent = "选好条件后点开始回测。";
    return;
  }
  const params = readParams();
  if (params.error) {
    $("note").textContent = params.error;
    return;
  }
  if (loadedQuery && loadedQuery !== queryKey(currentQuery())) {
    $("note").textContent = "条件变了，再点开始回测。";
    return;
  }
  const scope = rangeLine(params);
  const lock = params.selling
    ? "资金从买入锁到提前卖出；没卖出的锁到结算。"
    : "资金从买入锁到该市场结算。";
  const winDef = params.selling ? "胜率是净盈亏为正的笔数除以触发笔数。" : "胜率是结算为赢的笔数除以触发笔数。";
  const useLine = "占用是当时还没平仓的买入金额加买入手续费。月平均是这段时间里有持仓的每个月，按时间平均同时押着多少钱，再按月份平均。收益率是净盈亏除以月平均占用。";
  $("stats-scope").textContent = `${scope}这里每一笔信号都做成。${winDef}${useLine}`;
  $("bankroll-scope").textContent = `${scope}${lock}钱不够是买入时闲钱不够这一笔，价格和成交额那些条件已经筛过。同一时刻有多笔时，先买累计成交额更高的市场。胜率和盈亏只算做成的笔。${useLine}`;
  $("cats-scope").textContent = `${scope}按市场类别拆开。每一笔都做成。`;
  $("months-scope").textContent = `${scope}按结算日所在的 UTC 月份。累计是从窗口里最早的月份加到当月。`;

  const { trades, covered, soldCount } = selectTrades(params);
  const wins = trades.filter((t) => t.won).length;
  const gross = trades.reduce((s, t) => s + t.gross, 0);
  const fees = trades.reduce((s, t) => s + t.fee, 0);
  const net = trades.reduce((s, t) => s + t.net, 0);
  const invested = trades.reduce((s, t) => s + t.stake, 0);
  const avg = trades.length ? trades.reduce((s, t) => s + t.price, 0) / trades.length : 0;
  const peak = peakOpen(trades);
  const use = capitalUse(trades, params.from, params.to);
  const yieldText = use && use.monthlyAvg ? pct(net / use.monthlyAvg) : "—";

  $("note").textContent = trades.length
    ? `窗口里有价格的市场 ${covered.toLocaleString("zh-CN")} 个，触发 ${trades.length.toLocaleString("zh-CN")} 笔。${params.selling ? `提前卖出 ${soldCount.toLocaleString("zh-CN")} 笔，其余持有到结算。` : ""}最挤时 ${peak} 笔同时开着。全部做成投入 ${Math.round(invested).toLocaleString("zh-CN")} 美元，扣费前 ${money(gross)} 美元，手续费 ${fees.toFixed(0)} 美元，净盈亏 ${money(net)} 美元，收益率 ${yieldText}。`
    : `当前筛选下没有成交。窗口里有价格的市场 ${covered.toLocaleString("zh-CN")} 个。`;

  const cards = [
    ["触发笔数", trades.length.toLocaleString("zh-CN")],
    ["胜率", trades.length ? pct(wins / trades.length) : "—"],
    ["投入", invested ? Math.round(invested).toLocaleString("zh-CN") : "—"],
    ["净盈亏", money(net)],
    ["最大资金占用", use ? dollars(use.peak) : "—"],
    ["月平均资金占用", use ? dollars(use.monthlyAvg) : "—"],
    ["收益率", yieldText],
  ];
  $("stats").replaceChildren(
    ...cards.map(([k, v]) => {
      const el = document.createElement("div");
      el.className = "stat";
      const colored = k === "净盈亏" || k === "收益率";
      el.innerHTML = `<span>${k}</span><b class="${colored ? cls(net) : ""}">${v}</b>`;
      return el;
    })
  );

  const bankrolls = parseBankrolls($("bankrolls").value);
  fillTable(
    $("bankroll-table"),
    bankrolls.map((b) => {
      const s = simulate(trades, b);
      const book = capitalUse(s.takenRows, params.from, params.to);
      const bookYield = book && book.monthlyAvg ? s.profit / book.monthlyAvg : null;
      return [
        Math.round(b).toLocaleString("zh-CN"),
        Math.round(s.final).toLocaleString("zh-CN"),
        { html: money(s.profit), cls: cls(s.profit) },
        book ? dollars(book.peak) : "—",
        book ? dollars(book.monthlyAvg) : "—",
        { html: bookYield === null ? "—" : pct(bookYield), cls: cls(s.profit) },
        `${s.taken} / ${s.skipped}`,
        `${s.wins} / ${s.losses}`,
        s.taken ? pct(s.wins / s.taken) : "—",
      ];
    })
  );

  const byCat = new Map();
  const byMonth = new Map();
  for (const t of trades) {
    const cat = byCat.get(t.c) || { n: 0, wins: 0, gross: 0, net: 0 };
    cat.n += 1;
    cat.wins += t.won ? 1 : 0;
    cat.gross += t.gross;
    cat.net += t.net;
    byCat.set(t.c, cat);
    const month = monthKey(t.closed);
    const bucket = byMonth.get(month) || { n: 0, wins: 0, net: 0 };
    bucket.n += 1;
    bucket.wins += t.won ? 1 : 0;
    bucket.net += t.net;
    byMonth.set(month, bucket);
  }
  fillTable(
    $("cats"),
    [...byCat.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .map(([name, s]) => [
        CAT_LABEL[name] || name,
        s.n,
        pct(s.wins / s.n),
        { html: money(s.gross), cls: cls(s.gross) },
        { html: money(s.net), cls: cls(s.net) },
      ])
  );
  let running = 0;
  fillTable(
    $("months"),
    [...byMonth.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([name, s]) => {
        running += s.net;
        return [
          name,
          s.n,
          pct(s.wins / s.n),
          { html: money(s.net), cls: cls(s.net) },
          { html: money(running), cls: cls(running) },
        ];
      })
  );

  const profitOrders = trades.filter((t) => t.net > 0);
  const lossOrders = trades.filter((t) => t.net < 0);
  const shown = orderFilter === "win" ? profitOrders : orderFilter === "loss" ? lossOrders : trades;
  const ordered = shown.slice().sort((a, b) => {
    if (orderFilter === "win") return b.net - a.net || b.closed - a.closed;
    if (orderFilter === "loss") return a.net - b.net || b.closed - a.closed;
    return b.closed - a.closed || a.net - b.net;
  });
  $("order-title").textContent = `全部订单（${trades.length} 笔）`;
  $("order-hint").textContent = `${scope}这里是触发买入的全部订单。固定本金表只统计余额够、实际买进的单。`;
  for (const button of $("order-filter").querySelectorAll("button[data-filter]")) {
    const key = button.dataset.filter;
    const count = key === "win" ? profitOrders.length : key === "loss" ? lossOrders.length : trades.length;
    const label = key === "win" ? "盈利" : key === "loss" ? "亏损" : "全部";
    button.textContent = `${label} ${count}`;
    button.classList.toggle("on", key === orderFilter);
  }
  exportOrders = ordered;
  $("order-export").disabled = !ordered.length;
  renderOrders(ordered);
}

function renderOrders(orders) {
  const pages = Math.max(1, Math.ceil(orders.length / ORDER_PAGE_SIZE));
  if (orderPage > pages) orderPage = pages;
  if (orderPage < 1) orderPage = 1;
  const start = (orderPage - 1) * ORDER_PAGE_SIZE;
  fillTable(
    $("orders"),
    orders.slice(start, start + ORDER_PAGE_SIZE).map((t) => [
      dayKey(t.closed),
      t.u ? { href: t.u, text: t.q } : t.q,
      t.outcome,
      `第 ${t.day} 天`,
      timeKey(t.entry),
      t.price.toFixed(3),
      t.exitLabel,
      { html: money(t.net), cls: cls(t.net) },
      Math.round(t.v).toLocaleString("zh-CN"),
    ])
  );
  $("order-page").textContent = orders.length
    ? `第 ${orderPage} / ${pages} 页，每页 ${ORDER_PAGE_SIZE} 笔`
    : "第 0 / 0 页";
  $("order-prev").disabled = orderPage <= 1;
  $("order-next").disabled = orderPage >= pages || orders.length === 0;
}

function neededDays() {
  const params = readParams();
  if (params.error) return [];
  const days = [];
  for (let day = params.dayNear; day <= params.dayFar; day += 1) days.push(day);
  if (params.selling && params.profitExit) {
    for (let day = 1; day < params.dayNear; day += 1) days.push(day);
  } else if (params.selling) {
    days.push(params.sellDays);
  }
  return [...new Set(days)].filter((day) => day >= 1 && day <= MAX_DAYS).sort((a, b) => a - b);
}

function currentQuery() {
  return {
    from: $("from").value,
    to: $("to").value,
    category: $("category").value,
    minVolume: Number($("volume").value) || 0,
    days: neededDays(),
  };
}

function queryKey(query) {
  return JSON.stringify({
    from: query.from,
    to: query.to,
    category: query.category,
    minVolume: query.minVolume,
    days: query.days,
  });
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function setupRange() {
  if (!$("from").value || !$("to").value) {
    const end = todayUtc();
    $("to").value = end;
    $("from").value = shiftMonths(end, 12);
  }
  $("coverage").textContent = "选好条件后点开始回测。";
}

function afterControlChange(id) {
  if (id === "from" || id === "to") markQuick();
  orderPage = 1;
  if (!DATA) {
    $("note").textContent = "选好条件后点开始回测。";
    return;
  }
  if (loadedQuery !== queryKey(currentQuery())) {
    $("note").textContent = "条件变了，再点开始回测。";
    return;
  }
  render();
}

async function runBacktest() {
  const params = readParams();
  if (params.error) {
    $("note").textContent = params.error;
    return;
  }
  const query = currentQuery();
  if (!query.from || !query.to || query.from > query.to) {
    $("note").textContent = "开始日不能晚于结束日。";
    return;
  }
  if (!query.days.length) {
    $("note").textContent = "结束前天数填得不对。";
    return;
  }
  if (loadingQuotes) return;
  loadingQuotes = true;
  $("run-backtest").disabled = true;
  $("coverage").textContent = "正在读取价格…";
  try {
    const local = PMPull.filterQuotes(await PMPull.loadStored(), query);
    if (local.length) {
      DATA = { markets: local };
      loadedQuery = queryKey(query);
      $("coverage").textContent = `先用浏览器里已有的 ${local.length.toLocaleString("zh-CN")} 个市场，正在核对数据库…`;
      render();
    }
    const remote = await PMPull.loadRemote(query, (count) => {
      $("coverage").textContent = `正在读取数据库，已拿到 ${count.toLocaleString("zh-CN")} 个市场…`;
    });
    DATA = { markets: PMPull.mergeQuotes(local, remote) };
    loadedQuery = queryKey(query);
    $("coverage").textContent = DATA.markets.length
      ? `已载入 ${DATA.markets.length.toLocaleString("zh-CN")} 个市场，结算日 ${query.from} 到 ${query.to}。`
      : "这段条件没有已下载的价格。可以到单日买入页补拉。";
    orderPage = 1;
    render();
    markQuick();
  } catch (err) {
    if (DATA && DATA.markets.length) {
      $("coverage").textContent = `数据库没有读完：${err.message}。先用浏览器里已有的价格。`;
      render();
    } else {
      $("coverage").textContent = `数据没有载入：${err.message}`;
    }
  } finally {
    loadingQuotes = false;
    $("run-backtest").disabled = false;
  }
}

function latestDay() {
  return $("to").value || todayUtc();
}

function shiftMonths(iso, months) {
  const [y, m, d] = iso.split("-").map(Number);
  const anchor = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

function markQuick() {
  const end = latestDay();
  const from = $("from").value;
  const to = $("to").value;
  for (const button of $("quick-dates").querySelectorAll("button")) {
    const months = Number(button.dataset.months);
    button.classList.toggle("on", Boolean(end) && to === end && from === shiftMonths(end, months));
  }
}

function syncExit() {
  const profit = exitMode === "exit" && $("sell-mode").value === "profit";
  document.body.classList.toggle("strategy-exit", exitMode === "exit");
  document.body.classList.toggle("exit-profit", profit);
  $("page-title").textContent = exitMode !== "exit"
    ? "结束前窗口里买入，持有到结算"
    : profit
      ? "结束前窗口里买入，盈利超过就卖出"
      : "结束前窗口里买入，价格到了就卖出";
}

async function main() {
  setupRange();
  for (const id of ["from", "to", "day-from", "day-to", "threshold", "stake", "volume", "bankrolls", "fees", "category", "sell-mode", "profit-pct", "sell-days", "sell-lo", "sell-hi"]) {
    $(id).addEventListener("input", () => afterControlChange(id));
    $(id).addEventListener("change", () => afterControlChange(id));
  }
  $("run-backtest").addEventListener("click", runBacktest);
  for (const button of $("quick-dates").querySelectorAll("button")) {
    button.addEventListener("click", () => {
      const end = todayUtc();
      $("to").value = end;
      $("from").value = shiftMonths(end, Number(button.dataset.months));
      afterControlChange("from");
    });
  }
  $("order-prev").addEventListener("click", () => {
    orderPage -= 1;
    render();
  });
  $("order-next").addEventListener("click", () => {
    orderPage += 1;
    render();
  });
  for (const button of $("exit-tabs").querySelectorAll("button")) {
    button.addEventListener("click", () => {
      exitMode = button.dataset.exit;
      for (const tab of $("exit-tabs").querySelectorAll("button")) {
        tab.classList.toggle("on", tab === button);
      }
      syncExit();
      afterControlChange("exit");
    });
  }
  $("sell-mode").addEventListener("change", () => {
    syncExit();
    afterControlChange("sell-mode");
  });
  for (const button of $("order-filter").querySelectorAll("button[data-filter]")) {
    button.addEventListener("click", () => {
      orderFilter = button.dataset.filter;
      orderPage = 1;
      render();
    });
  }
  $("order-export").addEventListener("click", () => downloadOrders(exportOrders));
  render();
  markQuick();
}

main().catch((err) => {
  $("coverage").textContent = `数据没有载入：${err.message}`;
});
