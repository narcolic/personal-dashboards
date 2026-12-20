-- Account labels are editable metadata. Opening balances and settlement history retain their existing permissions.
grant update (account_label) on public.money_market_positions to authenticated;

create policy money_market_positions_rename on public.money_market_positions
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
