const CATEGORIES = [
  ["elections", "选举"],
  ["politics", "全部政治"],
  ["tweets_mentions", "推文 / 提及"],
  ["geopolitics", "地缘"],
  ["other", "其他政治"],
  ["recurring", "重复性日程"],
  ["art", "艺术"],
  ["weather", "天气"],
  ["pop_culture", "流行文化"],
  ["sports", "体育"],
  ["crypto", "加密"],
  ["finance", "金融"],
  ["all", "全部"],
];

const $ = (id) => document.getElementById(id);

function money(value) {
  return Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
}

function cash(value) {
  const number = Number(value || 0);
  const text = Math.abs(number).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (number > 0) return `+${text}`;
  if (number < 0) return `-${text}`;
  return "0.00";
}

function price(value) {
  return Number(value).toFixed(3);
}

function when(ts) {
  if (!ts) return "尚未扫描";
  return new Date(ts).toLocaleString("zh-CN", { hour12: false });
}

function hours(value) {
  if (value < 24) return `${value.toFixed(1)} 小时`;
  return `${(value / 24).toFixed(1)} 天`;
}

function day(ts) {
  if (!ts) return "—";
  return new Date(ts).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" });
}

function remain(endAt, settled) {
  if (settled) return "已结算";
  if (!endAt) return "—";
  const ms = endAt - Date.now();
  if (ms <= 0) return "已到期";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hoursLeft = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d${hoursLeft}h`;
  if (hoursLeft > 0) return `${hoursLeft}h${minutes}m`;
  return `${minutes}m`;
}

function shownPrice(value) {
  return value == null || !Number.isFinite(Number(value)) ? "—" : price(value);
}

function shownPnl(value) {
  return value == null || !Number.isFinite(Number(value)) ? "—" : `${cash(value)} 美元`;
}

function categoryLabel(id) {
  return CATEGORIES.find((item) => item[0] === id)?.[1] || id;
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function api(path, options) {
  const resp = await fetch(path, options);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `请求失败 ${resp.status}`);
  return data;
}

function fillCategories() {
  const options = CATEGORIES.map(([id, label]) => `<option value="${id}">${label}</option>`).join("");
  $("category").innerHTML = options;
  $("edit-category").innerHTML = options;
}

function readForm() {
  return {
    name: $("name").value.trim(),
    days: Number($("days").value),
    priceMin: Number($("price-min").value),
    priceMax: Number($("price-max").value),
    minVolume: Number($("min-volume").value),
    category: $("category").value,
    enabled: $("enabled").checked,
  };
}

function readEditForm() {
  return {
    name: $("edit-name").value.trim(),
    days: Number($("edit-days").value),
    priceMin: Number($("edit-price-min").value),
    priceMax: Number($("edit-price-max").value),
    minVolume: Number($("edit-min-volume").value),
    category: $("edit-category").value,
    enabled: $("edit-enabled").checked,
  };
}

function resetForm() {
  $("task-form").reset();
  $("days").value = "7";
  $("price-min").value = "0.8";
  $("price-max").value = "0.95";
  $("min-volume").value = "10000";
  $("enabled").checked = true;
}

function closeEdit() {
  $("edit-dialog").close();
  $("edit-status").textContent = "";
}

function editTask(task) {
  $("edit-id").value = task.id;
  $("edit-name").value = task.name;
  $("edit-days").value = String(task.days);
  $("edit-price-min").value = String(task.priceMin);
  $("edit-price-max").value = String(task.priceMax);
  $("edit-min-volume").value = String(task.minVolume);
  $("edit-category").value = task.category;
  $("edit-enabled").checked = task.enabled !== false;
  $("edit-status").textContent = "";
  $("edit-dialog").showModal();
  $("edit-name").focus();
}

function heldText(market) {
  const held = market.held || [];
  if (!held.length) return "";
  return held.map((item) => `${item.outcome} ${cash(item.amount).replace("+", "")} 美元`).join("，");
}

function renderMatches(task, result) {
  if (!result) return `<p class="empty">还没有扫描结果。</p>`;
  if (result.error) return `<p class="empty">上次扫描失败：${result.error}</p>`;
  if (!result.matches.length) return `<p class="empty">扫描完成：检查 ${money(result.scanned)} 个市场，命中 0 个。</p>`;
  const rows = result.matches.map((market) => {
    const hits = market.outcomes
      .filter((item) => item.matched)
      .map((item) => {
        const held = (market.held || []).find((row) => row.outcome === item.name);
        return `<form class="token-row add-form" data-task="${task.id}" data-market="${escapeHtml(market.id)}" data-outcome="${escapeHtml(item.name)}" data-token="${escapeHtml(item.tokenId || "")}" data-question="${escapeHtml(market.question)}" data-event="${escapeHtml(market.eventTitle)}" data-url="${escapeHtml(market.url)}">
          <span class="pill">${escapeHtml(item.name)} ${price(item.price)}</span>
          ${held ? `<span class="held">已有持仓 ${cash(held.amount).replace("+", "")} 美元</span>` : ""}
          <label>加仓金额<input name="amount" type="number" min="0.01" step="0.01" placeholder="美元" required></label>
          <label>买入价格<input name="entryPrice" type="number" min="0.001" max="0.999" step="0.001" value="${item.price}" required></label>
          <button type="submit" class="tiny">${held ? "继续加仓" : "保存加仓"}</button>
        </form>`;
      })
      .join("");
    const held = heldText(market);
    return `<tr class="${held ? "has-hold" : ""}">
      <td>
        <a class="market" href="${escapeHtml(market.url)}" target="_blank" rel="noopener">${escapeHtml(market.question)}</a>
        <div class="meta">${escapeHtml(market.eventTitle)}</div>
        ${held ? `<div class="held-banner">已有持仓：${escapeHtml(held)}。下次再扫到会继续提示。</div>` : ""}
      </td>
      <td>${hits}</td>
      <td class="num">${hours(market.hoursLeft)}</td>
      <td class="num">${money(market.volume)}</td>
    </tr>`;
  }).join("");
  return `<p class="meta">扫描于 ${when(result.ranAt)}，检查 ${money(result.scanned)} 个市场，命中 ${money(result.matches.length)} 个。</p>
    <table class="matches">
      <thead><tr><th>市场</th><th>落入区间的价格</th><th class="num">剩余</th><th class="num">成交额</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function scanSummary(result) {
  const scanned = money(result?.scanned || 0);
  const hits = money(result?.matches?.length || 0);
  return `扫描完成：检查 ${scanned} 个市场，命中 ${hits} 个。`;
}

function renderPnl(task) {
  const pnl = task.pnl || { openCount: 0, openCost: 0, settledCount: 0, profit: 0, loss: 0, net: 0 };
  return `<div class="pnl">
    <div><span>未结算</span><strong>${money(pnl.openCount)} 笔 · ${cash(pnl.openCost).replace("+", "")} 美元</strong></div>
    <div><span>累计赚了</span><strong class="up">${cash(pnl.profit).replace("+", "")} 美元</strong></div>
    <div><span>累计亏了</span><strong class="down">${cash(pnl.loss).replace("+", "")} 美元</strong></div>
    <div><span>净盈亏</span><strong class="${pnl.net > 0 ? "up" : pnl.net < 0 ? "down" : ""}">${cash(pnl.net)} 美元</strong></div>
  </div>`;
}

function renderPositions(task) {
  const positions = task.positions || [];
  if (!positions.length) return `<p class="empty">还没有加仓记录。扫到市场后，可在对应代币旁记下加仓金额。</p>`;
  const rows = positions.map((item) => {
    const settled = item.status === "settled";
    const status = settled
      ? (item.pnl > 0 ? "结算后赚了" : item.pnl < 0 ? "结算后亏了" : "结算后持平")
      : "未结算";
    const pnl = item.markPnl ?? (settled ? item.pnl : null);
    return `<tr>
      <td><a class="market" href="${escapeHtml(item.url || "#")}" target="_blank" rel="noopener">${escapeHtml(item.question || item.marketId)}</a><div class="meta">${escapeHtml(item.eventTitle || "")}</div></td>
      <td>${escapeHtml(item.outcome)}</td>
      <td class="num">${cash(item.amount).replace("+", "")}</td>
      <td class="num">${price(item.entryPrice)}</td>
      <td class="num">${shownPrice(item.currentPrice)}</td>
      <td class="num ${pnl > 0 ? "up" : pnl < 0 ? "down" : ""}">${shownPnl(pnl)}</td>
      <td>${day(item.endAt)}</td>
      <td class="num">${remain(item.endAt, settled)}</td>
      <td>${status}</td>
      <td><button type="button" class="danger tiny" data-drop="${task.id}" data-position="${item.id}">删除</button></td>
    </tr>`;
  }).join("");
  return `<table class="holds">
    <thead><tr><th>市场</th><th>代币</th><th class="num">加仓</th><th class="num">买入价</th><th class="num">当前价</th><th class="num">目前盈亏</th><th>结算日期</th><th class="num">距结算</th><th>状态</th><th></th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

function renderTasks(tasks) {
  if (!tasks.length) {
    $("task-list").innerHTML = `<p class="empty">还没有任务。先在上面保存一个。</p>`;
    return;
  }
  $("task-list").innerHTML = tasks.map((task) => `
    <article class="task" data-id="${task.id}">
      <div class="task-head">
        <div>
          <h3>${escapeHtml(task.name)}${task.enabled === false ? " · 已暂停" : ""}</h3>
          <p class="meta">结束小于 ${task.days} 天 · 价格 ${task.priceMin}–${task.priceMax} · 成交额大于 ${money(task.minVolume)} · ${categoryLabel(task.category)}</p>
          <p class="meta">上次扫描 ${when(task.lastRunAt)} · 命中 ${money(task.matchCount || 0)} 个${task.lastError ? ` · ${escapeHtml(task.lastError)}` : ""}</p>
        </div>
        <div class="task-actions">
          <button type="button" data-run="${task.id}">立即扫描</button>
          <button type="button" class="ghost" data-settle="${task.id}">核对结算</button>
          <button type="button" class="ghost" data-edit="${task.id}">编辑</button>
          <button type="button" class="ghost" data-toggle="${task.id}">${task.enabled === false ? "启用" : "暂停"}</button>
          <div class="delete-wrap">
            <button type="button" class="danger" data-delete="${task.id}">删除</button>
            <div class="delete-pop" hidden>
              <p>删除这个任务？加仓记录也会一起删掉。</p>
              <div class="delete-pop-actions">
                <button type="button" class="ghost" data-cancel-delete>取消</button>
                <button type="button" class="danger solid" data-confirm-delete="${task.id}">确认删除</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      ${renderPnl(task)}
      ${renderMatches(task, task.result)}
      <div class="section-head holds-head">
        <h4>加仓与结算</h4>
        <button type="button" class="ghost tiny" data-refresh-holds="${task.id}">刷新</button>
      </div>
      <p class="meta">按你记下的买入价和金额。未结算的目前盈亏按当前价格估算，结算后赢的代币按兑付价计算。累计只统计已结算的单子，不含手续费。</p>
      ${renderPositions(task)}
    </article>
  `).join("");
}

async function loadTasks() {
  $("list-status").textContent = "正在读取任务…";
  const data = await api("/api/monitor/tasks");
  renderTasks(data.tasks || []);
  $("list-status").textContent = `共 ${(data.tasks || []).length} 个任务，启用中的任务每 6 小时自动扫描一次。`;
  return data.tasks || [];
}

async function refreshWithSettle() {
  $("list-status").textContent = "正在核对结算…";
  const data = await api("/api/monitor/settle", { method: "POST" });
  renderTasks(data.tasks || []);
  $("list-status").textContent = `共 ${(data.tasks || []).length} 个任务，启用中的任务每 6 小时自动扫描一次。`;
}

fillCategories();

$("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("form-status").textContent = "正在保存…";
  $("save").disabled = true;
  try {
    $("form-status").textContent = "已保存，正在扫描…";
    const created = await api("/api/monitor/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(readForm()) });
    resetForm();
    await loadTasks();
    $("form-status").textContent = `任务已创建。${scanSummary(created.result)}`;
  } catch (error) {
    $("form-status").textContent = error.message;
    await loadTasks().catch(() => {});
  } finally {
    $("save").disabled = false;
  }
});

$("edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("edit-status").textContent = "正在保存…";
  $("edit-save").disabled = true;
  try {
    const id = $("edit-id").value;
    await api(`/api/monitor/tasks/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(readEditForm()),
    });
    closeEdit();
    await loadTasks();
    $("list-status").textContent = "已保存修改。参数变了的话，可点立即扫描看新结果。";
  } catch (error) {
    $("edit-status").textContent = error.message;
  } finally {
    $("edit-save").disabled = false;
  }
});

$("edit-cancel").addEventListener("click", () => {
  closeEdit();
});

$("edit-dialog").addEventListener("click", (event) => {
  if (event.target === $("edit-dialog")) closeEdit();
});

$("reload").addEventListener("click", () => {
  refreshWithSettle().catch((error) => {
    $("list-status").textContent = error.message;
  });
});

$("task-list").addEventListener("submit", async (event) => {
  const form = event.target.closest("form.add-form");
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const submit = form.querySelector("button[type=submit]");
  if (submit) submit.disabled = true;
  $("list-status").textContent = "正在保存加仓…";
  try {
    await api(`/api/monitor/tasks/${form.dataset.task}/positions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        marketId: form.dataset.market,
        outcome: form.dataset.outcome,
        amount: Number(data.get("amount")),
        entryPrice: Number(data.get("entryPrice")),
        tokenId: form.dataset.token,
        question: form.dataset.question,
        eventTitle: form.dataset.event,
        url: form.dataset.url,
      }),
    });
    await loadTasks();
  } catch (error) {
    $("list-status").textContent = error.message;
    if (submit) submit.disabled = false;
  }
});

function resetDeleteConfirm() {
  for (const pop of $("task-list").querySelectorAll(".delete-pop")) pop.hidden = true;
}

$("task-list").addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button || button.type === "submit") return;
  try {
    if (button.dataset.delete) {
      resetDeleteConfirm();
      const pop = button.parentElement?.querySelector(".delete-pop");
      if (pop) pop.hidden = false;
      return;
    } else if (button.dataset.cancelDelete != null) {
      resetDeleteConfirm();
      return;
    } else if (button.dataset.confirmDelete) {
      await api(`/api/monitor/tasks/${button.dataset.confirmDelete}`, { method: "DELETE" });
    } else if (button.dataset.drop) {
      if (!confirm("删除这条加仓记录？")) return;
      await api(`/api/monitor/tasks/${button.dataset.drop}/positions/${button.dataset.position}`, { method: "DELETE" });
    } else if (button.dataset.run) {
      $("list-status").textContent = "正在扫描…";
      const ran = await api(`/api/monitor/tasks/${button.dataset.run}/run`, { method: "POST" });
      await loadTasks();
      $("list-status").textContent = scanSummary(ran.result);
      return;
    } else if (button.dataset.settle) {
      $("list-status").textContent = "正在核对结算…";
      await api(`/api/monitor/tasks/${button.dataset.settle}/settle`, { method: "POST" });
    } else if (button.dataset.refreshHolds) {
      button.disabled = true;
      $("list-status").textContent = "正在刷新加仓与结算…";
      await api(`/api/monitor/tasks/${button.dataset.refreshHolds}/settle`, { method: "POST" });
      await loadTasks();
      $("list-status").textContent = "已刷新加仓与结算的最新数据。";
      return;
    } else if (button.dataset.edit) {
      const tasks = await api("/api/monitor/tasks").then((data) => data.tasks || []);
      const task = tasks.find((item) => item.id === button.dataset.edit);
      if (task) editTask(task);
      return;
    } else if (button.dataset.toggle) {
      const tasks = await api("/api/monitor/tasks").then((data) => data.tasks || []);
      const task = tasks.find((item) => item.id === button.dataset.toggle);
      if (!task) return;
      await api(`/api/monitor/tasks/${task.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...task, enabled: task.enabled === false }),
      });
    } else {
      resetDeleteConfirm();
      return;
    }
    await loadTasks();
  } catch (error) {
    $("list-status").textContent = error.message;
    button.disabled = false;
  }
});

loadTasks().then(() => refreshWithSettle()).catch((error) => {
  $("list-status").textContent = error.message;
});
