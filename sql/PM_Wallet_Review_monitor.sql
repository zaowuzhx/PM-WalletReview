-- Polymarket 市场监控
-- 前缀：PM_Wallet_Review_
-- Supabase / PostgreSQL 会把不带引号的名字存成小写。
-- 在现有回测库里执行即可，不必改 pm_wallet_review_market / outcome / price。

create table if not exists pm_wallet_review_monitor_task (
  id text primary key,
  name text not null,
  days numeric(8, 2) not null,
  price_min numeric(10, 6) not null,
  price_max numeric(10, 6) not null,
  min_volume numeric(20, 2) not null default 0,
  category text not null,
  enabled boolean not null default true,
  created_at bigint not null,
  updated_at bigint not null,
  last_run_at bigint not null default 0,
  last_error text not null default '',
  match_count integer not null default 0,
  scanned integer not null default 0
);

comment on table pm_wallet_review_monitor_task is '监控任务';
comment on column pm_wallet_review_monitor_task.id is '任务 ID';
comment on column pm_wallet_review_monitor_task.name is '任务名称';
comment on column pm_wallet_review_monitor_task.days is '距离结束小于多少天';
comment on column pm_wallet_review_monitor_task.price_min is '价格下限，不含';
comment on column pm_wallet_review_monitor_task.price_max is '价格上限，不含';
comment on column pm_wallet_review_monitor_task.min_volume is '累计成交额下限，美元';
comment on column pm_wallet_review_monitor_task.category is '类别，如 elections / crypto / all';
comment on column pm_wallet_review_monitor_task.enabled is '是否启用自动扫描';
comment on column pm_wallet_review_monitor_task.created_at is '创建时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_task.updated_at is '最后修改时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_task.last_run_at is '上次扫描时间，Unix 毫秒，0 表示尚未扫描';
comment on column pm_wallet_review_monitor_task.last_error is '上次扫描失败原因，成功则为空';
comment on column pm_wallet_review_monitor_task.match_count is '上次命中数量';
comment on column pm_wallet_review_monitor_task.scanned is '上次检查了多少个市场';

create table if not exists pm_wallet_review_monitor_scan (
  task_id text primary key references pm_wallet_review_monitor_task (id) on delete cascade,
  ran_at bigint not null,
  scanned integer not null default 0,
  truncated boolean not null default false,
  error text not null default ''
);

comment on table pm_wallet_review_monitor_scan is '每个任务最近一次扫描';
comment on column pm_wallet_review_monitor_scan.task_id is '所属任务';
comment on column pm_wallet_review_monitor_scan.ran_at is '扫描时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_scan.scanned is '检查了多少个市场';
comment on column pm_wallet_review_monitor_scan.truncated is '结果是否被截断，当前始终为 false';
comment on column pm_wallet_review_monitor_scan.error is '失败原因，成功则为空';

create table if not exists pm_wallet_review_monitor_match (
  task_id text not null references pm_wallet_review_monitor_task (id) on delete cascade,
  market_id text not null,
  question text not null default '',
  event_title text not null default '',
  url text not null default '',
  category text not null default '',
  volume numeric(20, 2) not null default 0,
  end_at bigint not null,
  primary key (task_id, market_id)
);

comment on table pm_wallet_review_monitor_match is '最近一次扫描命中的市场';
comment on column pm_wallet_review_monitor_match.market_id is 'Polymarket 市场 ID';
comment on column pm_wallet_review_monitor_match.question is '市场问题';
comment on column pm_wallet_review_monitor_match.event_title is '事件标题';
comment on column pm_wallet_review_monitor_match.url is '市场链接';
comment on column pm_wallet_review_monitor_match.category is '市场类别';
comment on column pm_wallet_review_monitor_match.volume is '累计成交额';
comment on column pm_wallet_review_monitor_match.end_at is '结束时间，Unix 毫秒；剩余时间用扫描时间现算';

create index if not exists idx_pm_wallet_review_monitor_match_task
  on pm_wallet_review_monitor_match (task_id, end_at, volume desc);

create table if not exists pm_wallet_review_monitor_match_outcome (
  task_id text not null,
  market_id text not null,
  outcome_name text not null,
  price numeric(10, 6) not null,
  token_id text not null default '',
  matched boolean not null default false,
  primary key (task_id, market_id, outcome_name),
  foreign key (task_id, market_id)
    references pm_wallet_review_monitor_match (task_id, market_id)
    on delete cascade
);

comment on table pm_wallet_review_monitor_match_outcome is '命中市场在扫描时的代币价格';
comment on column pm_wallet_review_monitor_match_outcome.outcome_name is '代币名称，如 Yes / No';
comment on column pm_wallet_review_monitor_match_outcome.price is '扫描时价格';
comment on column pm_wallet_review_monitor_match_outcome.token_id is 'CLOB 代币 ID';
comment on column pm_wallet_review_monitor_match_outcome.matched is '是否落入任务价格区间';

create table if not exists pm_wallet_review_monitor_position (
  id text primary key,
  task_id text not null references pm_wallet_review_monitor_task (id) on delete cascade,
  market_id text not null,
  outcome text not null,
  token_id text not null default '',
  question text not null default '',
  event_title text not null default '',
  url text not null default '',
  amount numeric(20, 2) not null,
  shares numeric(20, 4) not null,
  entry_price numeric(10, 6) not null,
  added_at bigint not null,
  updated_at bigint not null,
  status text not null default 'open' check (status in ('open', 'settled')),
  payout_price numeric(10, 6),
  proceeds numeric(20, 2),
  pnl numeric(20, 2),
  settled_at bigint,
  winner text not null default '',
  unique (task_id, market_id, outcome)
);

comment on table pm_wallet_review_monitor_position is '监控任务加仓记录；同一任务下同一市场同一代币合成一笔';
comment on column pm_wallet_review_monitor_position.id is '记录 ID';
comment on column pm_wallet_review_monitor_position.task_id is '所属任务';
comment on column pm_wallet_review_monitor_position.market_id is 'Polymarket 市场 ID';
comment on column pm_wallet_review_monitor_position.outcome is '代币名称';
comment on column pm_wallet_review_monitor_position.token_id is 'CLOB 代币 ID';
comment on column pm_wallet_review_monitor_position.question is '市场问题，市场以后扫不到也能展示';
comment on column pm_wallet_review_monitor_position.event_title is '事件标题';
comment on column pm_wallet_review_monitor_position.url is '市场链接';
comment on column pm_wallet_review_monitor_position.amount is '累计加仓金额，美元';
comment on column pm_wallet_review_monitor_position.shares is '累计份额';
comment on column pm_wallet_review_monitor_position.entry_price is '平均买入价';
comment on column pm_wallet_review_monitor_position.added_at is '首次加仓时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_position.updated_at is '最后加仓时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_position.status is 'open 未结算，settled 已结算';
comment on column pm_wallet_review_monitor_position.payout_price is '结算兑付价';
comment on column pm_wallet_review_monitor_position.proceeds is '结算拿回金额';
comment on column pm_wallet_review_monitor_position.pnl is '这笔盈亏，不含手续费';
comment on column pm_wallet_review_monitor_position.settled_at is '结算时间，Unix 毫秒';
comment on column pm_wallet_review_monitor_position.winner is '获胜代币名称';

create index if not exists idx_pm_wallet_review_monitor_position_task
  on pm_wallet_review_monitor_position (task_id, added_at desc);

alter table pm_wallet_review_monitor_task enable row level security;
alter table pm_wallet_review_monitor_scan enable row level security;
alter table pm_wallet_review_monitor_match enable row level security;
alter table pm_wallet_review_monitor_match_outcome enable row level security;
alter table pm_wallet_review_monitor_position enable row level security;

revoke all on table pm_wallet_review_monitor_task from anon, authenticated;
revoke all on table pm_wallet_review_monitor_scan from anon, authenticated;
revoke all on table pm_wallet_review_monitor_match from anon, authenticated;
revoke all on table pm_wallet_review_monitor_match_outcome from anon, authenticated;
revoke all on table pm_wallet_review_monitor_position from anon, authenticated;
