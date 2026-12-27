import { normalizeTaskInput, scanMarkets } from "./monitor-scan.js";
import {
  heldByMarket,
  loadMarketsById,
  markPositions,
  mergePosition,
  positionKey,
  settleOpenPositions,
  summarizePositions,
} from "./monitor-positions.js";

const SIX_HOURS = 6 * 60 * 60 * 1000;

function newId() {
  return crypto.randomUUID();
}

function annotateResult(result, positions) {
  if (!result) return result;
  const held = heldByMarket(positions);
  return {
    ...result,
    matches: (result.matches || []).map((market) => ({
      ...market,
      held: (held.get(market.id) || []).map((item) => ({
        id: item.id,
        outcome: item.outcome,
        amount: item.amount,
        shares: item.shares,
        entryPrice: item.entryPrice,
      })),
    })),
  };
}

export function createMonitorService(store) {
  const running = new Set();

  async function positionsOf(taskId) {
    return store.getPositions ? store.getPositions(taskId) : [];
  }

  async function settleTask(taskId) {
    const current = await positionsOf(taskId);
    if (!current.some((item) => item.status !== "settled")) return current;
    const next = await settleOpenPositions(current);
    await store.savePositions(taskId, next);
    return next;
  }

  async function packTask(task, markets) {
    const stored = await positionsOf(task.id);
    const result = await store.getResult(task.id);
    const quotes = markets || await loadMarketsById(
      stored.filter((item) => item.status !== "settled").map((item) => item.marketId),
      { optional: true }
    );
    const positions = markPositions(stored, quotes, result);
    return {
      ...task,
      result: annotateResult(result, stored),
      positions,
      pnl: summarizePositions(stored),
    };
  }

  async function runTask(task) {
    if (running.has(task.id)) throw new Error("这个任务正在扫描");
    running.add(task.id);
    const started = Date.now();
    try {
      const scan = await scanMarkets(task, started);
      const positions = await settleTask(task.id);
      const result = annotateResult({
        ranAt: started,
        scanned: scan.scanned,
        truncated: scan.truncated,
        matches: scan.matches,
        error: "",
      }, positions);
      await store.saveResult(task.id, result);
      const next = {
        ...task,
        lastRunAt: started,
        lastError: "",
        matchCount: scan.matches.length,
        scanned: scan.scanned,
      };
      await store.saveTask(next);
      return { task: next, result, positions, pnl: summarizePositions(positions) };
    } catch (error) {
      const message = error instanceof Error ? error.message : "扫描失败";
      const result = {
        ranAt: started,
        scanned: 0,
        truncated: false,
        matches: [],
        error: message,
      };
      await store.saveResult(task.id, result);
      const next = {
        ...task,
        lastRunAt: started,
        lastError: message,
        matchCount: 0,
      };
      await store.saveTask(next);
      throw error;
    } finally {
      running.delete(task.id);
    }
  }

  return {
    intervalMs: SIX_HOURS,
    async list() {
      const tasks = await store.listTasks();
      const rows = [];
      for (const task of tasks) {
        rows.push({ task, positions: await positionsOf(task.id) });
      }
      const markets = await loadMarketsById(
        rows.flatMap((row) => row.positions.filter((item) => item.status !== "settled").map((item) => item.marketId)),
        { optional: true }
      );
      const items = [];
      for (const row of rows) {
        items.push(await packTask(row.task, markets));
      }
      return items;
    },
    async create(input) {
      const fields = normalizeTaskInput(input);
      const now = Date.now();
      const task = {
        id: newId(),
        ...fields,
        createdAt: now,
        updatedAt: now,
        lastRunAt: 0,
        lastError: "",
        matchCount: 0,
        scanned: 0,
      };
      await store.saveTask(task);
      return runTask(task);
    },
    async update(id, input) {
      const current = await store.getTask(id);
      if (!current) throw new Error("任务不存在");
      const fields = normalizeTaskInput({ ...current, ...input });
      const task = {
        ...current,
        ...fields,
        updatedAt: Date.now(),
      };
      await store.saveTask(task);
      return task;
    },
    async remove(id) {
      const current = await store.getTask(id);
      if (!current) throw new Error("任务不存在");
      await store.deleteTask(id);
    },
    async run(id) {
      const task = await store.getTask(id);
      if (!task) throw new Error("任务不存在");
      return runTask(task);
    },
    async addPosition(id, input) {
      const task = await store.getTask(id);
      if (!task) throw new Error("任务不存在");
      const positions = await positionsOf(id);
      const key = positionKey(String(input?.marketId || ""), String(input?.outcome || ""));
      const index = positions.findIndex((item) => positionKey(item.marketId, item.outcome) === key);
      const next = mergePosition(index >= 0 ? positions[index] : null, input);
      if (index >= 0) positions[index] = next;
      else positions.unshift(next);
      await store.savePositions(id, positions);
      return packTask(task);
    },
    async removePosition(id, positionId) {
      const task = await store.getTask(id);
      if (!task) throw new Error("任务不存在");
      const positions = await positionsOf(id);
      const next = positions.filter((item) => item.id !== positionId);
      if (next.length === positions.length) throw new Error("持仓记录不存在");
      await store.savePositions(id, next);
      return packTask(task);
    },
    async settle(id) {
      const task = await store.getTask(id);
      if (!task) throw new Error("任务不存在");
      await settleTask(id);
      return packTask(task);
    },
    async settleAll() {
      const tasks = await store.listTasks();
      const done = [];
      for (const task of tasks) {
        try {
          done.push(await settleTask(task.id));
        } catch (error) {
          done.push({
            taskId: task.id,
            error: error instanceof Error ? error.message : "结算核对失败",
          });
        }
      }
      return done;
    },
    async runDue(now = Date.now()) {
      const tasks = await store.listTasks();
      const done = [];
      for (const task of tasks) {
        if (!task.enabled) continue;
        if (task.lastRunAt && now - task.lastRunAt < SIX_HOURS) continue;
        try {
          done.push(await runTask(task));
        } catch (error) {
          done.push({
            task,
            error: error instanceof Error ? error.message : "扫描失败",
          });
        }
      }
      await this.settleAll();
      return done;
    },
  };
}
