# Money market funds — foundation and rollout

## Phase 1 (local changes)

- `App.Portfolio/MoneyMarket` contains the pure end-of-day replay calculator and dated rate resolver.
- `20261220085549_money_market_funds.sql` adds the shared catalogue, yield observations, dated fees, positions, append-only settlement/reconciliation events, subscription history, and manual net rate fallback. Do not apply to production until the API and portfolio integrations are ready.
- The three Fidelity Class R Flex Distributing ISINs are seeded; **no sample yield is seeded as live data**. The fee baseline is the reference date of the Greek pricing page (12 May 2026), not a verified historical fee change date.
- The existing portfolio deletion command recognizes the new restrictive foreign key. Other existing accounting behavior is unchanged.

## Accounting conventions

- Opening is a confirmed end-of-day checkpoint; events must have a later effective settlement date. On each date, accrue on the prior invested balance, then apply dated settlement events in sequence. A deposit begins accruing the next day. Withdrawals default to invested shares first; an explicit pending component is supported.
- Opening net contributions (deposits less withdrawals), total balance and optional pending income are distinct. If a pending split is omitted, the engine uses an estimated split and reports it as such. An opening or reconciliation during a delayed month-end settlement may need an explicit previous-month pending amount in a later iteration.
- Reinvestment uses an injected business-day calendar: only prior-month income moves into invested principal on the first business day. No daily compounding. The production provider calendar and exact settlement/rounding behavior still need validation. Daily accrual is retained to 12 decimal places; UI rounds for display.
- Normalized daily gross fund factors are fractions, not percent points. Fee is annual fraction / 365. The resolver applies the effective plan and fee for each accrual date, preferring newer manually entered **net** APY over stale observations without deducting a fee again. Missing rates without a usable fallback produce an incomplete valuation; carried/manual rates are estimates. Provider adapters must validate whether published distribution factors cover multiple days and normalize before replay.
- A reconciliation records the submitted previous estimate, actual balance, signed adjustment, optional pending component, notes and request ID. Replay uses the actual balance as the checkpoint; audit records remain immutable. Confirmed earnings = confirmed balance less net contributions. Subsequent accrual is separate. Withdrawn earnings still count in lifetime earnings, even if lifetime net contributions become negative. This is not a tax cost basis or realized sale P&L.
- Request IDs prevent duplicate event inserts, while commands must also serialize against the existing cash accounting lock and validate replay before committing. The cash_amount column identifies internal transfers; phase 4 connects it to tracked cash.

## Next implementation stages

1. Fidelity XLSX adapter: download the two public files, detect headers, match by ISIN, validate dates and distribution factors, preserve source data, reject invalid/duplicate rows, cache/download once, idempotent upsert. Manual APY remains usable if retrieval fails. CSV samples show all 3 ISINs on 17 Dec 2026, daily factors 0.000074148 EUR, 0.000119422 USD, 0.000116896 GBP; historical coverage and programmatic retrieval are unverified.
2. Authenticated API/store: position opening, dated plan changes, manual rates, settlement and reconciliation (with validated request idempotency and audit), Revalue. No public shared-rate writes from clients.
3. Combined portfolio valuation, cash ledger, contribution reporting, activity, snapshots, MCP and FX completeness; do not expose partial or misleading totals. Extend tests for all scoped balances and historical flows. Reconcile does not rewrite existing snapshots automatically.
4. Frontend: Revolut Flexible Cash Fund product, currency and plan dropdowns; fund manager/ISIN resolved internally. Existing Terminal components and translations, actions Deposit, Withdraw, Change Plan, Revalue, Reconcile Balance. Allow account opening checkpoint for existing funds.

## Verification

- `dotnet test backend/PortfolioTerminal.sln --filter FullyQualifiedName~MoneyMarket`
- `MONEY_MARKET_TEST_DATABASE` must point to a disposable PostgreSQL server with create database permissions for migration/RLS test (creates/drops a dedicated test database). Never use production.

## Phase 2–3 local test preview (2026-12-20)

Implemented the Fidelity XLSX adapter, bounded HTTP retrieval, shared five-minute result cache and idempotent yield upsert. Samples are exercised via synthetic XLSX tests; the live files could not be downloaded in this session. The provider normalizes a factor inconsistent with the published annualized daily yield to annualized yield / 365 and marks it estimated. This behavior and the provider holiday calendar need real-file validation. Reconciliation remains the authoritative balance checkpoint.

The authenticated API and Revolut-first preview page are implemented for opening positions, recording external deposits/withdrawals, recording plan changes and manual net APY, revaluation and reconciliation. The original-currency cards distinguish estimated and confirmed balances and show settlement history. The opening date is end of day, and subsequent deposits/withdrawals/reconciliations must be after it. Plan and manual APY entries are dated; duplicate manual rate entries for the same date and plan currently conflict rather than overwrite history. At this stage the preview intentionally excluded MMFs from portfolio totals; the following phase descriptions supersede that limitation. Do not duplicate funds already tracked elsewhere.

### Local preview test checklist

1. Use a disposable/local Supabase PostgreSQL database that has the existing schema, portfolio and authenticated test user. Apply `supabase/migrations/20261220085549_money_market_funds.sql` to that **test database only**, after existing migrations. Do not apply it to production just to test the preview.
2. Configure the local backend to use that database and matching Supabase authentication. Run `dotnet run --project backend/src/App.Api` in the normal Development launch profile. The API preview routes are mapped in Development; other environments need `MoneyMarket__EnablePreview=true`.
3. In a separate PowerShell terminal at the repository root set `$env:VITE_ENABLE_MMF_PREVIEW='true'` and `$env:VITE_API_BASE_URL='http://localhost:5080'`, then `npm run dev`. These overrides ensure the preview is opt-in and does not accidentally use the production API. Use the existing test Supabase auth configuration.
4. Open Portfolio > MMF (`/portfolio/money-market`); select a test portfolio, USD, Premium, opening checkpoint yesterday, net contributions $10,000, actual balance $10,000, pending earnings $0, manual APY 3.65%. With a one-day accrual and no newer Fidelity observations, estimated balance should be $10,001. No duplicate earnings after refreshing.
5. Reconcile today's balance to $10,006 with $6 pending. Confirm contributions remain $10,000, earnings are $6, and the adjustment is +$5 if the starting estimate was $10,001. Record a $100 external deposit after the checkpoint, then test repeat refresh and history. Change the plan on a later effective date. Do not use real balances while testing.
6. Click Revalue. The official files may be unreachable; in that case a warning must appear and the last usable rate remains available. Check the source date, net APY and observed count if retrieval succeeds. Compare to the Revolut app for the same date. An older manually entered net APY must not have service fees deducted again.
7. Run `dotnet test backend/PortfolioTerminal.sln`; for the migration and real-store regression set `MONEY_MARKET_TEST_DATABASE` to a **disposable PostgreSQL server** connection string (test creates and drops its own database). Current verification: full backend suite 186 pass, 8 database tests skipped; frontend typecheck/build passes. No live database migration applied.

The API now directly references Microsoft.Bcl.Cryptography 10.0.16 to override the vulnerable 10.0.2 transitive dependency (GHSA-jhxf-6qff-p2jg). No security audit policy was suppressed.


## Phase 4 - integrated preview

- Cash-accounting queries and validations include signed internal fund transfers from the existing locked ledger. External fund deposits/withdrawals affect only the daily external flow, and reconcile events are excluded. Imported opening balances are acquisition baselines, not fresh contributions. The migration is detected in the same DB transaction for backward-compatible upgrades.
- The portfolio dashboard combines fund balances with security values and tracked cash, includes funds in allocations, and links each fund row to the fund page. Fund lifetime earnings are displayed separately from security unrealized/realized gain. Unit quantity/price fields are intentionally not applicable. Current FX must be available; when fund or FX data is incomplete the dashboard cannot silently report a complete total.
- New snapshots include as-of fund balances, fund cash transfers and external flows. Version 5 marks MMF-aware scopes; total P&L includes lifetime fund earnings, separately captured in scope metadata. Security unrealized and realized P&L remain unchanged; combined snapshot cost basis uses fund carrying balance, not tax cost basis. Old snapshots are not automatically backfilled. A comparable closing snapshot is required for combined daily change.
- Read-only live MCP holdings, summary and allocation include funds when `MoneyMarket__EnablePreview=true`. Fund rows carry an internal identifier, balance and separate earnings. No stock quote is fetched for these rows. Market data or incomplete fund-rate coverage can still prevent a usable snapshot. Current daily-change analysis excludes fund accrual, with warning.
- The standalone fund history records monetary events. Unified activity, contributions, hub and automated Fidelity refresh are implemented in phase 5 below. Preview stays opt-in; no live deployment or migration.
- Added cash-ledger regression scenarios to the disposable database test: reject unfunded transfers, route withdrawal into tracked cash, fund a later deposit, and check as-of snapshot amounts.


## Phase 5 - activity, contributions, hub and daily refresh

- Unified activity returns each fund opening and monetary event as its own read-only kind. Filtering, sorting, and pagination run in SQL across security transactions, cash withdrawals, and MMFs; no synthetic security transactions. The recent activity panel uses the same endpoint. Fund activity retains its account, amount, cash-transfer portion and reconciliation adjustment.
- Contribution analytics count only the external part of fund deposits and external fund withdrawals. Opening checkpoints, internal cash transfers, and reconciliation adjustments are not fresh-money flows. Funds' opening net contributions may include earlier money, which is not attributed to the checkpoint month.
- The app hub value includes tracked cash and MMF balances, with FX completeness checks. The snapshot job refreshes shared Fidelity rates only when fund positions existed on the valuation date; if observations arrive, it replays the valuation before persisting. Missing rates without a fallback still prevent an incomplete snapshot; existing rates are retained when downloads fail. The app does not require the user to know the fund manager or ISIN.
- Added regression coverage of the unified activity query, external-only contributions, rate refresh before snapshot, and user isolation. The real PostgreSQL integration and actual workbooks remain the acceptance gates because the execution environment cannot access Docker or resolve fidelity.ie.

### Run the database and live-source acceptance gate locally

From the repository root in your own PowerShell, with Docker Desktop running:

```powershell
.\backend\tests\Run-MoneyMarketDatabaseTests.ps1 -CheckLiveFidelity
```

This creates a uniquely named disposable PostgreSQL 16 container bound to an ephemeral loopback port. It sets only test-specific environment variables, runs the MMF/Activity/snapshot/parser tests, checks the live workbooks if the switch is supplied, restores the prior environment and stops its own container. No existing Supabase database or volume is used. Without the switch it verifies database accounting independently of external internet access. This script has been syntax checked, but cannot be executed end-to-end inside the current restricted session. If the live workbook check fails, run again without the switch to distinguish a source-access/format issue from a database issue.

Once these checks pass, use the local preview checklist above with an isolated full application database and matching test auth. Explicitly enable both `MoneyMarket__EnablePreview=true` and `VITE_ENABLE_MMF_PREVIEW=true` when testing MCP. The migration and preview are not applied to production by these commands.


### Database and live-source gate � passed on 20 December 2026

The developer ran `Run-MoneyMarketDatabaseTests.ps1 -CheckLiveFidelity` locally against the disposable PostgreSQL container. After correcting the port-discovery shell script and serializing database fixtures (PostgreSQL roles are cluster-wide), the run reported **42 passed, 0 failed, 0 skipped**. This verifies the actual migration, ownership and append-only tests, money-movement and activity integration, live Fidelity workbook download/parsing and yield persistence for all three share classes, and the snapshot tests. Manual UI acceptance and production migration/deployment have not yet been performed. The live feed check verifies ingestibility and ISIN coverage; it does not establish exact day-by-day agreement with Revolut balances or the holiday calendar.


## Local acceptance against the existing hosted database - 20 December 2026

At the developer's request, the reviewed additive MMF migration was applied to the existing Supabase project (`personal dashboards`). The migration filename now matches its recorded remote version (`20261220085549`). Verification: seven new tables, RLS enabled on all seven, three fund catalogue rows, fifteen fee rows, zero positions, and zero observations. No existing holdings or personal positions were changed.

The frontend and API preview flags have been removed; MMF is always available in the new application version. The earlier opt-in preview instructions above are historical. Restart the local backend and frontend and visit `/portfolio/money-market`. The frontend defaults to the local API in development unless explicitly configured otherwise. No application deployment was performed. For local acceptance, prefer a dedicated test portfolio and avoid counting an existing holding twice. Deleting test positions does not automatically undo any historical snapshots produced during testing. The existing production application must be updated before relying on its portfolio totals with MMF positions present.


## Simplified fund entry and Activity flow

The Activity Add Transaction action menu includes Flexible Cash Fund (Open fund, Deposit, Withdraw). Both screens share the same forms. The account label defaults to Personal, contributions default to the entered opening balance, pending earnings are optional, and the advanced section offers overrides. For imported holdings, use the actual lifetime contributions if known. Open fund requests dated end-of-day opening balances, not a new external cash deposit. Later settlement dates must be after the opening checkpoint.

The authenticated POST `/api/portfolio/money-market/quotes?date=YYYY-MM-DD` refreshes public observations using the existing bounded provider cache and returns calculated net annualized rates by currency and Revolut plan as of the selected date, plus provider warnings. The quote uses the same daily factor and dated fees as the valuation resolver; it is not an independently verified Revolut app APY. No quote is persisted as a manual rate. Same-day manual net rates now take precedence over same-day public observations until newer published yields arrive. No additional database migration is needed.


## Flex Funds UI polish

The UI uses the user-facing name Flex Funds, with no product field or static explanatory banner. Valuation diagnostics and refresh errors appear only when relevant, in collapsed details. Explicit quote refresh and Revalue bypass the cached failed provider result (concurrent refreshes are coalesced); routine automatic updates retain the failure cooldown and successful refreshes remain cached. The frontend shows loading, completion, or an expandable API/provider error instead of silently retrying. No database changes.
