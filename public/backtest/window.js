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

function rangeDays(fromIso, toIso) {
  if (!fromIso || !toIso || fromIso > toIso) return 0;
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 0;
  return Math.round((toMs - fromMs) / 86400000) + 1;
}

function annualized(rate, days) {
  if (rate == null || !Number.isFinite(rate) || !(days > 0)) return null;
  return rate * 365 / days;
}

function pctOrDash(rate) {
  return rate == null || !Number.isFinite(rate) ? "—" : pct(rate);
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

function capitalSeries(trades, fromIso, toIso) {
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

  let open = 0;
  let i = 0;
  while (i < events.length && events[i].t <= fromMs) {
    open += events[i].d;
    i += 1;
  }
  const points = [{ t: fromMs, v: Math.max(0, open) }];
  let peak = points[0].v;
  while (i < events.length && events[i].t < toMs) {
    const t = events[i].t;
    while (i < events.length && events[i].t === t) {
      open += events[i].d;
      i += 1;
    }
    const v = Math.max(0, open);
    if (v > peak) peak = v;
    if (points[points.length - 1].t === t) points[points.length - 1].v = v;
    else points.push({ t, v });
  }
  if (points[points.length - 1].t !== toMs) {
    points.push({ t: toMs, v: points[points.length - 1].v });
  }
  return { points, peak, fromMs, toMs };
}

function utcStamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function niceMax(n) {
  if (!(n > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(n));
  const m = n / exp;
  const step = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10;
  return step * exp;
}

function occupancyAt(points, t) {
  let v = points[0].v;
  for (let i = 1; i < points.length; i += 1) {
    if (points[i].t > t) break;
    v = points[i].v;
  }
  return v;
}

const CAPITAL_COLORS = ["#1f4d3a", "#9d2c2c", "#3d5a80", "#8a5a12", "#5c4d7a"];
const capitalHidden = new Set();

let capitalChartState = null;

function capitalSeriesKey(bankroll, kind) {
  return `${kind}:${bankroll}`;
}

function capitalSeriesHidden(bankroll, kind) {
  return capitalHidden.has(capitalSeriesKey(bankroll, kind));
}

function renderCapitalChart(books) {
  const wrap = $("capital-chart");
  const scope = $("capital-chart-scope");
  if (!wrap || !scope) return;
  scope.textContent = "横轴是结算日区间，含首尾，按 UTC。纵轴是按起始资金实际做成的单，当时还没平仓的买入金额加买入手续费。每条实线对应一个起始资金，虚线是该起始资金的月平均资金占用。点图例可以显示或隐藏对应曲线。";
  wrap.replaceChildren();
  capitalChartState = null;
  if (!books) {
    const empty = document.createElement("p");
    empty.className = "capital-chart-empty";
    empty.textContent = "当前筛选下没有占用资金。";
    wrap.appendChild(empty);
    return;
  }
  if (!books.length) {
    const empty = document.createElement("p");
    empty.className = "capital-chart-empty";
    empty.textContent = "请填写起始资金。";
    wrap.appendChild(empty);
    return;
  }
  const usable = books.filter((book) => book.series && book.series.points.length);
  if (!usable.length) {
    const empty = document.createElement("p");
    empty.className = "capital-chart-empty";
    empty.textContent = "当前筛选下没有占用资金。";
    wrap.appendChild(empty);
    return;
  }

  const series = usable[0].series;
  const width = 960;
  const height = 280;
  const pad = { l: 64, r: 16, t: 16, b: 36 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const visiblePeak = usable.flatMap((book) => {
    const values = [];
    if (!capitalSeriesHidden(book.bankroll, "occ")) values.push(book.series.peak);
    if (book.monthlyAvg > 0 && !capitalSeriesHidden(book.bankroll, "avg")) values.push(book.monthlyAvg);
    return values;
  });
  const peak = Math.max(...(visiblePeak.length ? visiblePeak : usable.map((book) => Math.max(book.series.peak, book.monthlyAvg || 0))), 1);
  const yMax = niceMax(peak);
  const xOf = (t) => pad.l + ((t - series.fromMs) / (series.toMs - series.fromMs)) * plotW;
  const yOf = (v) => pad.t + (1 - v / yMax) * plotH;

  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "占用资金曲线");

  const yTicks = 4;
  for (let i = 0; i <= yTicks; i += 1) {
    const value = (yMax * i) / yTicks;
    const y = yOf(value);
    const grid = document.createElementNS(ns, "line");
    grid.setAttribute("x1", String(pad.l));
    grid.setAttribute("x2", String(width - pad.r));
    grid.setAttribute("y1", String(y));
    grid.setAttribute("y2", String(y));
    grid.setAttribute("stroke", "#e3ddd2");
    svg.appendChild(grid);
    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", String(pad.l - 8));
    label.setAttribute("y", String(y + 4));
    label.setAttribute("text-anchor", "end");
    label.setAttribute("fill", "#6b645b");
    label.setAttribute("font-size", "11");
    label.textContent = dollars(value);
    svg.appendChild(label);
  }

  const xTicks = 3;
  for (let i = 0; i <= xTicks; i += 1) {
    const t = series.fromMs + ((series.toMs - series.fromMs) * i) / xTicks;
    const x = xOf(t);
    const label = document.createElementNS(ns, "text");
    label.setAttribute("x", String(x));
    label.setAttribute("y", String(height - 12));
    label.setAttribute("text-anchor", i === 0 ? "start" : i === xTicks ? "end" : "middle");
    label.setAttribute("fill", "#6b645b");
    label.setAttribute("font-size", "11");
    label.textContent = new Date(Math.min(t, series.toMs - 1)).toISOString().slice(0, 10);
    svg.appendChild(label);
  }

  for (const book of usable) {
    if (!(book.monthlyAvg > 0) || capitalSeriesHidden(book.bankroll, "avg")) continue;
    const avg = document.createElementNS(ns, "line");
    avg.setAttribute("x1", String(pad.l));
    avg.setAttribute("x2", String(width - pad.r));
    avg.setAttribute("y1", String(yOf(book.monthlyAvg)));
    avg.setAttribute("y2", String(yOf(book.monthlyAvg)));
    avg.setAttribute("stroke", book.color);
    avg.setAttribute("stroke-dasharray", "5 4");
    avg.setAttribute("opacity", "0.7");
    svg.appendChild(avg);
  }

  for (const book of usable) {
    if (capitalSeriesHidden(book.bankroll, "occ")) continue;
    const points = book.series.points;
    let line = `M ${xOf(points[0].t)} ${yOf(points[0].v)}`;
    for (let i = 1; i < points.length; i += 1) {
      const cur = points[i];
      line += ` H ${xOf(cur.t)} V ${yOf(cur.v)}`;
    }
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", line);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", book.color);
    path.setAttribute("stroke-width", "2");
    svg.appendChild(path);
  }

  const hover = document.createElementNS(ns, "line");
  hover.setAttribute("y1", String(pad.t));
  hover.setAttribute("y2", String(pad.t + plotH));
  hover.setAttribute("stroke", "#1f4d3a");
  hover.setAttribute("stroke-dasharray", "3 3");
  hover.setAttribute("visibility", "hidden");
  svg.appendChild(hover);

  wrap.appendChild(svg);

  const legend = document.createElement("p");
  legend.className = "capital-legend";
  for (const book of usable) {
    const name = Math.round(book.bankroll).toLocaleString("zh-CN");
    const occ = document.createElement("button");
    occ.type = "button";
    occ.className = capitalSeriesHidden(book.bankroll, "occ") ? "off" : "";
    occ.setAttribute("aria-pressed", capitalSeriesHidden(book.bankroll, "occ") ? "false" : "true");
    occ.innerHTML = `<i style="border-top-color:${book.color}"></i>起始资金 ${name}`;
    occ.addEventListener("click", () => {
      const key = capitalSeriesKey(book.bankroll, "occ");
      if (capitalHidden.has(key)) capitalHidden.delete(key);
      else capitalHidden.add(key);
      renderCapitalChart(usable);
    });
    legend.appendChild(occ);
    if (book.monthlyAvg > 0) {
      const avg = document.createElement("button");
      avg.type = "button";
      avg.className = capitalSeriesHidden(book.bankroll, "avg") ? "avg off" : "avg";
      avg.setAttribute("aria-pressed", capitalSeriesHidden(book.bankroll, "avg") ? "false" : "true");
      avg.innerHTML = `<i style="border-top-color:${book.color}"></i>${name} 月平均`;
      avg.addEventListener("click", () => {
        const key = capitalSeriesKey(book.bankroll, "avg");
        if (capitalHidden.has(key)) capitalHidden.delete(key);
        else capitalHidden.add(key);
        renderCapitalChart(usable);
      });
      legend.appendChild(avg);
    }
  }
  wrap.appendChild(legend);

  const tip = document.createElement("div");
  tip.className = "capital-tip";
  tip.hidden = true;
  wrap.appendChild(tip);

  const showAt = (clientX) => {
    const box = svg.getBoundingClientRect();
    if (!(box.width > 0)) return;
    const x = ((clientX - box.left) / box.width) * width;
    const clamped = Math.min(width - pad.r, Math.max(pad.l, x));
    const t = series.fromMs + ((clamped - pad.l) / plotW) * (series.toMs - series.fromMs);
    hover.setAttribute("x1", String(clamped));
    hover.setAttribute("x2", String(clamped));
    hover.setAttribute("visibility", "visible");
    tip.hidden = false;
    const shown = usable.filter((book) => !capitalSeriesHidden(book.bankroll, "occ"));
    tip.innerHTML = `${utcStamp(t)} UTC${shown.map((book) => `<b>起始资金 ${Math.round(book.bankroll).toLocaleString("zh-CN")}：${dollars(occupancyAt(book.series.points, t))} 美元</b>`).join("")}`;
    const wrapBox = wrap.getBoundingClientRect();
    const left = Math.min(wrapBox.width - 220, Math.max(8, clientX - wrapBox.left + 12));
    tip.style.left = `${left}px`;
    tip.style.top = "12px";
  };
  const hide = () => {
    hover.setAttribute("visibility", "hidden");
    tip.hidden = true;
  };
  svg.addEventListener("mousemove", (ev) => showAt(ev.clientX));
  svg.addEventListener("mouseleave", hide);
  capitalChartState = { books: usable };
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
  if (!DATA) return;
  const params = readParams();
  if (params.error) {
    $("note").textContent = params.error;
    renderCapitalChart(null);
    return;
  }
  const scope = rangeLine(params);
  const lock = params.selling
    ? "资金从买入锁到提前卖出；没卖出的锁到结算。"
    : "资金从买入锁到该市场结算。";
  const winDef = params.selling ? "胜率是净盈亏为正的笔数除以触发笔数。" : "胜率是结算为赢的笔数除以触发笔数。";
  const useLine = "占用是当时还没平仓的买入金额加买入手续费。月平均是这段时间里有持仓的每个月，按时间平均同时押着多少钱，再按月份平均。交易资金收益率是净盈亏除以月平均占用。";
  const annualLine = "折合年化是区间收益率乘以 365，再除以结算区间天数。天数含首尾，按 UTC。";
  $("stats-scope").textContent = `${scope}这里每一笔信号都做成。${winDef}${useLine}占用资金收益率是净盈亏除以最大资金占用，最大资金占用当作一开始要准备的本金。${annualLine}`;
  $("bankroll-scope").textContent = `${scope}${lock}钱不够是买入时闲钱不够这一笔，价格和成交额那些条件已经筛过。同一时刻有多笔时，先买累计成交额更高的市场。胜率和盈亏只算做成的笔。${useLine}占用资金收益率是盈利除以起始资金，闲置现金也算占用成本。${annualLine}`;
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
  const days = rangeDays(params.from, params.to);
  const tradeYield = use && use.monthlyAvg ? net / use.monthlyAvg : null;
  const occupiedYield = use && use.peak ? net / use.peak : null;
  const yieldText = pctOrDash(tradeYield);
  const occupiedYieldText = pctOrDash(occupiedYield);
  const yieldAnnualText = pctOrDash(annualized(tradeYield, days));
  const occupiedAnnualText = pctOrDash(annualized(occupiedYield, days));

  $("note").textContent = trades.length
    ? `窗口里有价格的市场 ${covered.toLocaleString("zh-CN")} 个，触发 ${trades.length.toLocaleString("zh-CN")} 笔。${params.selling ? `提前卖出 ${soldCount.toLocaleString("zh-CN")} 笔，其余持有到结算。` : ""}最挤时 ${peak} 笔同时开着。全部做成投入 ${Math.round(invested).toLocaleString("zh-CN")} 美元，扣费前 ${money(gross)} 美元，手续费 ${fees.toFixed(0)} 美元，净盈亏 ${money(net)} 美元，交易资金收益率 ${yieldText}，折合年化 ${yieldAnnualText}，占用资金收益率 ${occupiedYieldText}，折合年化 ${occupiedAnnualText}。`
    : `当前筛选下没有成交。窗口里有价格的市场 ${covered.toLocaleString("zh-CN")} 个。`;

  const cards = [
    ["触发笔数", trades.length.toLocaleString("zh-CN")],
    ["胜率", trades.length ? pct(wins / trades.length) : "—"],
    ["投入", invested ? Math.round(invested).toLocaleString("zh-CN") : "—"],
    ["净盈亏", money(net)],
    ["最大资金占用", use ? dollars(use.peak) : "—"],
    ["月平均资金占用", use ? dollars(use.monthlyAvg) : "—"],
    ["交易资金收益率", yieldText],
    ["交易资金收益率年化", yieldAnnualText],
    ["占用资金收益率", occupiedYieldText],
    ["占用资金收益率年化", occupiedAnnualText],
  ];
  $("stats").replaceChildren(
    ...cards.map(([k, v]) => {
      const el = document.createElement("div");
      el.className = "stat";
      const colored = k === "净盈亏" || k.includes("收益率");
      el.innerHTML = `<span>${k}</span><b class="${colored ? cls(net) : ""}">${v}</b>`;
      return el;
    })
  );
  const bankrolls = parseBankrolls($("bankrolls").value);
  const books = bankrolls.map((b, i) => {
    const s = simulate(trades, b);
    const book = capitalUse(s.takenRows, params.from, params.to);
    return {
      bankroll: b,
      sim: s,
      book,
      series: capitalSeries(s.takenRows, params.from, params.to),
      monthlyAvg: book ? book.monthlyAvg : 0,
      color: CAPITAL_COLORS[i % CAPITAL_COLORS.length],
    };
  });
  fillTable(
    $("bankroll-table"),
    books.map(({ bankroll: b, sim: s, book }) => {
      const bookYield = book && book.monthlyAvg ? s.profit / book.monthlyAvg : null;
      const bookOccupiedYield = b ? s.profit / b : null;
      return [
        Math.round(b).toLocaleString("zh-CN"),
        Math.round(s.final).toLocaleString("zh-CN"),
        { html: money(s.profit), cls: cls(s.profit) },
        book ? dollars(book.peak) : "—",
        book ? dollars(book.monthlyAvg) : "—",
        { html: pctOrDash(bookYield), cls: cls(s.profit) },
        { html: pctOrDash(annualized(bookYield, days)), cls: cls(s.profit) },
        { html: pctOrDash(bookOccupiedYield), cls: cls(s.profit) },
        { html: pctOrDash(annualized(bookOccupiedYield, days)), cls: cls(s.profit) },
        `${s.taken} / ${s.skipped}`,
        `${s.wins} / ${s.losses}`,
        s.taken ? pct(s.wins / s.taken) : "—",
      ];
    })
  );
  renderCapitalChart(books);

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

function setupRange() {
  let minT = Infinity;
  let maxT = 0;
  const catCounts = {};
  for (const market of DATA.markets) {
    if (!POLITICS.has(market.c)) continue;
    if (market.t < minT) minT = market.t;
    if (market.t > maxT) maxT = market.t;
    catCounts[market.c] = (catCounts[market.c] || 0) + 1;
  }
  if (!Number.isFinite(minT) || !maxT) {
    $("coverage").textContent = "还没有价格。先到单日买入页补拉。";
    return;
  }
  const yearStart = maxT - 365 * 86400;
  const fromTs = Math.max(minT, yearStart);
  $("from").value = dayKey(fromTs);
  $("to").value = dayKey(maxT);
  const politics = [...POLITICS].reduce((sum, name) => sum + (catCounts[name] || 0), 0);
  $("coverage").textContent = `价格来自已经下载的历史，政治市场 ${politics.toLocaleString("zh-CN")} 个，结算日 ${dayKey(minT)} 到 ${dayKey(maxT)}。下面默认取其中最近一年。价格用 0 到 1 表示，0.9 就是 90%。本地只存了结算前 1 到 ${MAX_DAYS} 天的价格。`;
}

function latestDay() {
  let maxT = 0;
  for (const market of DATA.markets) if (market.t > maxT) maxT = market.t;
  return maxT ? dayKey(maxT) : "";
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
  const remote = await PMPull.loadRemote();
  DATA = { markets: remote };
  const stored = await PMPull.loadStored();
  if (stored.length) {
    const remoteIds = new Set(DATA.markets.map((market) => String(market.id)));
    const missing = stored.filter((market) => !remoteIds.has(String(market.id)));
    DATA.markets = PMPull.mergeQuotes(DATA.markets, stored);
    if (missing.length) await PMPull.saveRemote(missing);
  }
  setupRange();
  for (const id of ["from", "to", "day-from", "day-to", "threshold", "stake", "volume", "bankrolls", "fees", "category", "sell-mode", "profit-pct", "sell-days", "sell-lo", "sell-hi"]) {
    $(id).addEventListener("input", () => {
      if (id === "from" || id === "to") markQuick();
      orderPage = 1;
      render();
    });
    $(id).addEventListener("change", () => {
      if (id === "from" || id === "to") markQuick();
      orderPage = 1;
      render();
    });
  }
  for (const button of $("quick-dates").querySelectorAll("button")) {
    button.addEventListener("click", () => {
      const end = latestDay();
      if (!end) return;
      $("to").value = end;
      $("from").value = shiftMonths(end, Number(button.dataset.months));
      markQuick();
      orderPage = 1;
      render();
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
      orderPage = 1;
      render();
    });
  }
  $("sell-mode").addEventListener("change", () => {
    syncExit();
    orderPage = 1;
    render();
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
