function num(value) {
  return Number(value);
}

function text(value) {
  return value == null ? "" : String(value);
}

export function taskFromRow(row) {
  return {
    id: row.id,
    name: row.name,
    days: num(row.days),
    priceMin: num(row.price_min),
    priceMax: num(row.price_max),
    minVolume: num(row.min_volume),
    category: row.category,
    enabled: row.enabled !== false,
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
    lastRunAt: num(row.last_run_at),
    lastError: text(row.last_error),
    matchCount: num(row.match_count),
    scanned: num(row.scanned),
  };
}

export function positionFromRow(row) {
  return {
    id: row.id,
    marketId: row.market_id,
    outcome: row.outcome,
    question: text(row.question),
    eventTitle: text(row.event_title),
    url: text(row.url),
    tokenId: text(row.token_id),
    amount: num(row.amount),
    shares: num(row.shares),
    entryPrice: num(row.entry_price),
    addedAt: num(row.added_at),
    updatedAt: num(row.updated_at),
    status: row.status === "settled" ? "settled" : "open",
    payoutPrice: row.payout_price == null ? null : num(row.payout_price),
    proceeds: row.proceeds == null ? null : num(row.proceeds),
    pnl: row.pnl == null ? null : num(row.pnl),
    settledAt: row.settled_at == null ? null : num(row.settled_at),
    winner: text(row.winner),
  };
}

export function resultFromRows(scan, matches, outcomes) {
  if (!scan) return null;
  const ranAt = num(scan.ran_at);
  const byMarket = new Map();
  for (const row of matches) {
    const endAt = num(row.end_at);
    byMarket.set(row.market_id, {
      id: row.market_id,
      question: text(row.question),
      eventTitle: text(row.event_title),
      url: text(row.url),
      category: text(row.category),
      volume: num(row.volume),
      endAt,
      hoursLeft: Math.round(((endAt - ranAt) / 3600000) * 10) / 10,
      outcomes: [],
    });
  }
  for (const row of outcomes) {
    const market = byMarket.get(row.market_id);
    if (!market) continue;
    market.outcomes.push({
      name: row.outcome_name,
      price: num(row.price),
      tokenId: text(row.token_id),
      matched: row.matched === true,
    });
  }
  const list = [...byMarket.values()];
  list.sort((a, b) => a.endAt - b.endAt || b.volume - a.volume);
  return {
    ranAt,
    scanned: num(scan.scanned),
    truncated: scan.truncated === true,
    matches: list,
    error: text(scan.error),
  };
}

async function withTx(withClient, work) {
  return withClient(async (client) => {
    await client.query("begin");
    try {
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      try {
        await client.query("rollback");
      } catch {
        // The connection may already be gone.
      }
      throw error;
    }
  });
}

export function createPgMonitorStore(withClient) {
  return {
    async listTasks() {
      return withClient(async (client) => {
        const { rows } = await client.query(`
          select id, name, days, price_min, price_max, min_volume, category, enabled,
                 created_at, updated_at, last_run_at, last_error, match_count, scanned
          from pm_wallet_review_monitor_task
          order by created_at desc, id
        `);
        return rows.map(taskFromRow);
      });
    },
    async getTask(id) {
      return withClient(async (client) => {
        const { rows } = await client.query(
          `
            select id, name, days, price_min, price_max, min_volume, category, enabled,
                   created_at, updated_at, last_run_at, last_error, match_count, scanned
            from pm_wallet_review_monitor_task
            where id = $1
          `,
          [id]
        );
        return rows[0] ? taskFromRow(rows[0]) : null;
      });
    },
    async saveTask(task) {
      return withClient(async (client) => {
        await client.query(
          `
            insert into pm_wallet_review_monitor_task (
              id, name, days, price_min, price_max, min_volume, category, enabled,
              created_at, updated_at, last_run_at, last_error, match_count, scanned
            ) values (
              $1, $2, $3, $4, $5, $6, $7, $8,
              $9, $10, $11, $12, $13, $14
            )
            on conflict (id) do update set
              name = excluded.name,
              days = excluded.days,
              price_min = excluded.price_min,
              price_max = excluded.price_max,
              min_volume = excluded.min_volume,
              category = excluded.category,
              enabled = excluded.enabled,
              updated_at = excluded.updated_at,
              last_run_at = excluded.last_run_at,
              last_error = excluded.last_error,
              match_count = excluded.match_count,
              scanned = excluded.scanned
          `,
          [
            task.id,
            task.name,
            task.days,
            task.priceMin,
            task.priceMax,
            task.minVolume,
            task.category,
            task.enabled !== false,
            task.createdAt,
            task.updatedAt,
            task.lastRunAt || 0,
            task.lastError || "",
            task.matchCount || 0,
            task.scanned || 0,
          ]
        );
        return task;
      });
    },
    async deleteTask(id) {
      await withClient((client) =>
        client.query("delete from pm_wallet_review_monitor_task where id = $1", [id])
      );
    },
    async getResult(id) {
      return withClient(async (client) => {
        const scan = await client.query(
          `
            select task_id, ran_at, scanned, truncated, error
            from pm_wallet_review_monitor_scan
            where task_id = $1
          `,
          [id]
        );
        if (!scan.rows[0]) return null;
        const matches = await client.query(
          `
            select task_id, market_id, question, event_title, url, category, volume, end_at
            from pm_wallet_review_monitor_match
            where task_id = $1
          `,
          [id]
        );
        const outcomes = await client.query(
          `
            select task_id, market_id, outcome_name, price, token_id, matched
            from pm_wallet_review_monitor_match_outcome
            where task_id = $1
            order by market_id, outcome_name
          `,
          [id]
        );
        return resultFromRows(scan.rows[0], matches.rows, outcomes.rows);
      });
    },
    async saveResult(id, result) {
      const matches = Array.isArray(result?.matches) ? result.matches : [];
      await withTx(withClient, async (client) => {
        await client.query("delete from pm_wallet_review_monitor_match where task_id = $1", [id]);
        await client.query(
          `
            insert into pm_wallet_review_monitor_scan (task_id, ran_at, scanned, truncated, error)
            values ($1, $2, $3, $4, $5)
            on conflict (task_id) do update set
              ran_at = excluded.ran_at,
              scanned = excluded.scanned,
              truncated = excluded.truncated,
              error = excluded.error
          `,
          [
            id,
            result?.ranAt || Date.now(),
            result?.scanned || 0,
            result?.truncated === true,
            result?.error || "",
          ]
        );
        for (const market of matches) {
          const marketId = String(market.id || "");
          if (!marketId) continue;
          await client.query(
            `
              insert into pm_wallet_review_monitor_match (
                task_id, market_id, question, event_title, url, category, volume, end_at
              ) values ($1, $2, $3, $4, $5, $6, $7, $8)
            `,
            [
              id,
              marketId,
              market.question || "",
              market.eventTitle || "",
              market.url || "",
              market.category || "",
              Number(market.volume) || 0,
              Number(market.endAt) || 0,
            ]
          );
          for (const outcome of market.outcomes || []) {
            const name = String(outcome.name || "");
            if (!name) continue;
            await client.query(
              `
                insert into pm_wallet_review_monitor_match_outcome (
                  task_id, market_id, outcome_name, price, token_id, matched
                ) values ($1, $2, $3, $4, $5, $6)
              `,
              [
                id,
                marketId,
                name,
                Number(outcome.price) || 0,
                outcome.tokenId || "",
                outcome.matched === true,
              ]
            );
          }
        }
      });
    },
    async getPositions(id) {
      return withClient(async (client) => {
        const { rows } = await client.query(
          `
            select id, market_id, outcome, token_id, question, event_title, url,
                   amount, shares, entry_price, added_at, updated_at, status,
                   payout_price, proceeds, pnl, settled_at, winner
            from pm_wallet_review_monitor_position
            where task_id = $1
            order by added_at desc, id
          `,
          [id]
        );
        return rows.map(positionFromRow);
      });
    },
    async savePositions(id, positions) {
      const list = Array.isArray(positions) ? positions : [];
      await withTx(withClient, async (client) => {
        await client.query("delete from pm_wallet_review_monitor_position where task_id = $1", [id]);
        for (const item of list) {
          if (!item?.id) continue;
          await client.query(
            `
              insert into pm_wallet_review_monitor_position (
                id, task_id, market_id, outcome, token_id, question, event_title, url,
                amount, shares, entry_price, added_at, updated_at, status,
                payout_price, proceeds, pnl, settled_at, winner
              ) values (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $13, $14,
                $15, $16, $17, $18, $19
              )
            `,
            [
              item.id,
              id,
              item.marketId,
              item.outcome,
              item.tokenId || "",
              item.question || "",
              item.eventTitle || "",
              item.url || "",
              Number(item.amount) || 0,
              Number(item.shares) || 0,
              Number(item.entryPrice) || 0,
              item.addedAt || Date.now(),
              item.updatedAt || Date.now(),
              item.status === "settled" ? "settled" : "open",
              item.payoutPrice == null ? null : Number(item.payoutPrice),
              item.proceeds == null ? null : Number(item.proceeds),
              item.pnl == null ? null : Number(item.pnl),
              item.settledAt == null ? null : Number(item.settledAt),
              item.winner || "",
            ]
          );
        }
      });
    },
  };
}

export function monitorStoreError(error) {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/pm_wallet_review_monitor_|relation .* does not exist/i.test(message)) {
    return "监控数据表还没建好，请先执行 SQL";
  }
  return message || "服务器错误";
}
