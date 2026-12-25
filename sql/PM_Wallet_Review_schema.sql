-- Polymarket 回测行情
-- 前缀：PM_Wallet_Review_
-- Supabase / PostgreSQL 会把不带引号的名字存成小写，
-- 实际表名是 pm_wallet_review_market / outcome / price。

create table if not exists pm_wallet_review_market (
  id text primary key,
  question text not null default '',
  url text not null default '',
  event_title text not null default '',
  category text not null default '',
  volume numeric(20, 2) not null default 0,
  closed_ts bigint not null,
  fee_rate numeric(10, 6) not null default 0,
  updated_at timestamptz not null default now()
);

comment on table pm_wallet_review_market is '回测市场';
comment on column pm_wallet_review_market.id is 'Polymarket 市场 ID';
comment on column pm_wallet_review_market.question is '市场问题';
comment on column pm_wallet_review_market.url is '市场链接';
comment on column pm_wallet_review_market.event_title is '事件标题';
comment on column pm_wallet_review_market.category is '类别，如 elections / geopolitics / art';
comment on column pm_wallet_review_market.volume is '市场累计成交额';
comment on column pm_wallet_review_market.closed_ts is '结算时间，Unix 秒，UTC';
comment on column pm_wallet_review_market.fee_rate is '吃单手续费率';
comment on column pm_wallet_review_market.updated_at is '最后写入时间';

create index if not exists idx_pm_wallet_review_market_closed
  on pm_wallet_review_market (closed_ts);
create index if not exists idx_pm_wallet_review_market_category
  on pm_wallet_review_market (category);

create table if not exists pm_wallet_review_outcome (
  market_id text not null references pm_wallet_review_market (id) on delete cascade,
  outcome_name text not null,
  payout numeric(10, 6) not null,
  primary key (market_id, outcome_name)
);

comment on table pm_wallet_review_outcome is '回测市场结果';
comment on column pm_wallet_review_outcome.outcome_name is '结果名称，如 Yes / No';
comment on column pm_wallet_review_outcome.payout is '结算兑付，0 / 0.5 / 1';

create table if not exists pm_wallet_review_price (
  market_id text not null,
  outcome_name text not null,
  days_before smallint not null check (days_before between 1 and 14),
  tick_ts bigint not null,
  price numeric(10, 6) not null,
  primary key (market_id, outcome_name, days_before, tick_ts),
  foreign key (market_id, outcome_name)
    references pm_wallet_review_outcome (market_id, outcome_name)
    on delete cascade
);

comment on table pm_wallet_review_price is '结算前抽样价格';
comment on column pm_wallet_review_price.days_before is '结算前天数，1 到 14';
comment on column pm_wallet_review_price.tick_ts is '价格时间，Unix 秒，UTC';
comment on column pm_wallet_review_price.price is '价格，0 到 1';

create index if not exists idx_pm_wallet_review_price_market_day
  on pm_wallet_review_price (market_id, days_before);

alter table pm_wallet_review_market enable row level security;
alter table pm_wallet_review_outcome enable row level security;
alter table pm_wallet_review_price enable row level security;

revoke all on table pm_wallet_review_market from anon, authenticated;
revoke all on table pm_wallet_review_outcome from anon, authenticated;
revoke all on table pm_wallet_review_price from anon, authenticated;

-- 监控表见 sql/PM_Wallet_Review_monitor.sql
