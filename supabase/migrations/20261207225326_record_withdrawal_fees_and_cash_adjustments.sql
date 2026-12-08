alter table public.portfolio_cash_withdrawals
  add column fee_amount numeric(12, 2) not null default 0,
  add column cash_adjustment numeric not null default 0,
  add constraint portfolio_cash_withdrawals_fee_check
    check (fee_amount >= 0 and fee_amount < amount),
  add constraint portfolio_cash_withdrawals_adjustment_check
    check (cash_adjustment > '-Infinity'::numeric and cash_adjustment < amount);

comment on column public.portfolio_cash_withdrawals.fee_amount is
  'Broker fee withheld from the gross withdrawal amount. External cash received is amount minus fee.';
comment on column public.portfolio_cash_withdrawals.cash_adjustment is
  'Signed cash difference applied before the gross withdrawal when clearing the tracked balance.';
