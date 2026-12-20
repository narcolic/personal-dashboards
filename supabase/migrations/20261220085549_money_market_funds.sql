-- MMF foundation. Catalogue/rates are shared, account history is individually owned.
create table public.money_market_funds (
  isin text primary key check (isin ~ '^[A-Z]{2}[A-Z0-9]{10}$'),
  name text not null,
  manager text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  share_class text not null
);
insert into public.money_market_funds values
  ('IE000AZVL3K0', 'Fidelity Euro Fund', 'Fidelity', 'EUR', 'Class R Flex Distributing'),
  ('IE000H9J0QX4', 'Fidelity US Dollar Fund', 'Fidelity', 'USD', 'Class R Flex Distributing'),
  ('IE0002RUHW32', 'Fidelity Sterling Fund', 'Fidelity', 'GBP', 'Class R Flex Distributing');

create table public.money_market_fund_yields (
  isin text not null references public.money_market_funds(isin),
  valuation_date date not null,
  -- Calendar-day normalized rate. Never store a multi-day factor as a daily rate.
  daily_factor numeric(20,15) not null check (daily_factor between -1 and 1),
  published_annual_yield numeric(20,15),
  source text not null,
  retrieved_at timestamptz not null default now(),
  estimated boolean not null default false,
  primary key (isin, valuation_date)
);

create table public.money_market_fee_history (
  provider text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  plan text not null check (plan in ('standard','plus','premium','metal','ultra')),
  effective_date date not null,
  annual_fee numeric(12,9) not null check (annual_fee between 0 and 1),
  source text not null,
  primary key (provider, currency, plan, effective_date)
);
-- Initial schedule uses the pricing page reference date as an assumed baseline.
-- The precise historical fee effective date still needs confirmation.
insert into public.money_market_fee_history (provider,currency,plan,effective_date,annual_fee,source)
select 'revolut', currency, plan, date '2026-05-12', fee, 'https://www.revolut.com/en-GR/our-pricing-plans/'
from (values
  ('EUR','standard',0.0090), ('EUR','plus',0.0075), ('EUR','premium',0.0030), ('EUR','metal',0.0015), ('EUR','ultra',0.0005),
  ('USD','standard',0.0150), ('USD','plus',0.0125), ('USD','premium',0.0075), ('USD','metal',0.0050), ('USD','ultra',0.0015),
  ('GBP','standard',0.0125), ('GBP','plus',0.0100), ('GBP','premium',0.0050), ('GBP','metal',0.0025), ('GBP','ultra',0.0010)
) fees(currency,plan,fee);

create table public.money_market_positions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  portfolio_id uuid not null constraint money_market_positions_portfolio_id_fkey references public.portfolios(id) on delete restrict,
  isin text not null references public.money_market_funds(isin),
  provider text not null check (char_length(btrim(provider)) between 1 and 100),
  account_label text not null check (char_length(btrim(account_label)) between 1 and 100),
  opening_date date not null,
  opening_net_contributions numeric(28,12) not null check (opening_net_contributions between -1000000000000000 and 1000000000000000),
  opening_balance numeric(28,12) not null check (opening_balance between 0 and 1000000000000000),
  opening_pending_earnings numeric(28,12) check (opening_pending_earnings between 0 and opening_balance),
  notes text,
  created_at timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, portfolio_id, provider, isin, account_label)
);
create index money_market_positions_portfolio_idx on public.money_market_positions(portfolio_id);
create index money_market_positions_isin_idx on public.money_market_positions(isin);

create table public.money_market_position_events (
  id uuid primary key default gen_random_uuid(),
  position_id uuid not null,
  user_id uuid not null,
  event_date date not null,
  sequence bigint generated always as identity,
  kind text not null check (kind in ('deposit','withdrawal','reconcile')),
  amount numeric(28,12) not null check (amount between 0 and 1000000000000000),
  pending_earnings numeric(28,12) check (pending_earnings between 0 and amount),
  -- Internal movement in/out of tracked portfolio cash; remaining amount is external.
  cash_amount numeric(28,12) not null default 0 check (cash_amount between 0 and amount),
  previous_estimated_balance numeric(28,12) check (previous_estimated_balance between 0 and 1000000000000000),
  reconciliation_adjustment numeric(28,12) generated always as (case when kind = 'reconcile' then amount - previous_estimated_balance end) stored,
  request_id uuid not null,
  notes text,
  created_at timestamptz not null default now(),
  foreign key (position_id,user_id) references public.money_market_positions(id,user_id) on delete cascade,
  unique (position_id, request_id),
  check ((kind = 'reconcile' and previous_estimated_balance is not null and cash_amount = 0)
    or (kind in ('deposit','withdrawal') and amount > 0 and previous_estimated_balance is null)),
  check (kind <> 'deposit' or pending_earnings is null)
);
create index money_market_position_events_order_idx on public.money_market_position_events(position_id,event_date,sequence);

create table public.money_market_subscription_history (
  position_id uuid not null,
  user_id uuid not null,
  effective_date date not null,
  plan text not null check (plan in ('standard','plus','premium','metal','ultra')),
  created_at timestamptz not null default now(),
  foreign key (position_id,user_id) references public.money_market_positions(id,user_id) on delete cascade,
  primary key (position_id,effective_date)
);

create table public.money_market_manual_rates (
  position_id uuid not null,
  user_id uuid not null,
  effective_date date not null,
  plan text not null check (plan in ('standard','plus','premium','metal','ultra')),
  annual_net_rate numeric(20,15) not null check (annual_net_rate between -1 and 1),
  created_at timestamptz not null default now(),
  foreign key (position_id,user_id) references public.money_market_positions(id,user_id) on delete cascade,
  primary key (position_id,effective_date,plan)
);

-- Shared source tables are read-only to end users. Trusted provider ingestion will use system access.
alter table public.money_market_funds enable row level security;
alter table public.money_market_fund_yields enable row level security;
alter table public.money_market_fee_history enable row level security;
revoke all on public.money_market_funds, public.money_market_fund_yields, public.money_market_fee_history from public, anon, authenticated;
grant select on public.money_market_funds, public.money_market_fund_yields, public.money_market_fee_history to authenticated;
create policy money_market_funds_read on public.money_market_funds for select to authenticated using (true);
create policy money_market_yields_read on public.money_market_fund_yields for select to authenticated using (true);
create policy money_market_fees_read on public.money_market_fee_history for select to authenticated using (true);

-- Financial history is append-only for API users; commands must serialize and validate a full replay.
alter table public.money_market_positions enable row level security;
alter table public.money_market_position_events enable row level security;
alter table public.money_market_subscription_history enable row level security;
alter table public.money_market_manual_rates enable row level security;
revoke all on public.money_market_positions, public.money_market_position_events, public.money_market_subscription_history, public.money_market_manual_rates from public, anon, authenticated;
grant select, insert on public.money_market_positions, public.money_market_position_events, public.money_market_subscription_history, public.money_market_manual_rates to authenticated;
create policy money_market_positions_select on public.money_market_positions for select to authenticated using ((select auth.uid()) = user_id);
create policy money_market_positions_insert on public.money_market_positions for insert to authenticated
  with check ((select auth.uid()) = user_id and exists (select 1 from public.portfolios p where p.id = portfolio_id and p.user_id = (select auth.uid())));
create policy money_market_events_select on public.money_market_position_events for select to authenticated using ((select auth.uid()) = user_id);
create policy money_market_events_insert on public.money_market_position_events for insert to authenticated
  with check ((select auth.uid()) = user_id and exists (select 1 from public.money_market_positions p where p.id = position_id and event_date > p.opening_date));
create policy money_market_subscriptions_select on public.money_market_subscription_history for select to authenticated using ((select auth.uid()) = user_id);
create policy money_market_subscriptions_insert on public.money_market_subscription_history for insert to authenticated
  with check ((select auth.uid()) = user_id and exists (select 1 from public.money_market_positions p where p.id = position_id and effective_date >= p.opening_date));
create policy money_market_manual_rates_select on public.money_market_manual_rates for select to authenticated using ((select auth.uid()) = user_id);
create policy money_market_manual_rates_insert on public.money_market_manual_rates for insert to authenticated
  with check ((select auth.uid()) = user_id and exists (select 1 from public.money_market_positions p where p.id = position_id and effective_date >= p.opening_date));
notify pgrst, 'reload schema';
