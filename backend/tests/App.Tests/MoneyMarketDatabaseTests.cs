using Npgsql;
using PortfolioTerminal.Data;
using PortfolioTerminal.Portfolio.Activity;
using PortfolioTerminal.Portfolio.Transactions;
using PortfolioTerminal.Portfolio.SecurityMetadata;
using PortfolioTerminal.Portfolio.Cash;
using PortfolioTerminal.Portfolio.MoneyMarket;

namespace PortfolioTerminal.Tests;

[Collection("PostgreSQL integration tests")]
public sealed class MoneyMarketDatabaseTests
{
    [MoneyMarketDatabaseFact]
    public async Task MigrationPreservesOwnershipAndAppendOnlyAudit()
    {
        var connectionString = Environment.GetEnvironmentVariable("MONEY_MARKET_TEST_DATABASE")!;
        var database = "mmf_qa_" + Guid.NewGuid().ToString("N");
        await using var admin = new NpgsqlConnection(connectionString);
        await admin.OpenAsync();
        await using (var create = new NpgsqlCommand($"create database {database}", admin)) await create.ExecuteNonQueryAsync();
        var builder = new NpgsqlConnectionStringBuilder(connectionString) { Database = database, Pooling = false };
        try
        {
            await using var db = new NpgsqlConnection(builder.ConnectionString);
            await db.OpenAsync();
            await using (var setup = new NpgsqlCommand("""
                create schema auth;
                create table auth.users(id uuid primary key);
                create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
                do $$ begin
                  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
                  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
                end $$;
                grant usage on schema auth,public to authenticated;
                grant execute on function auth.uid() to authenticated;
                create table public.portfolios(id uuid primary key, user_id uuid not null references auth.users(id), name text not null default 'Test portfolio');
                grant select on public.portfolios to authenticated;
                create table public.transactions(id uuid primary key default gen_random_uuid(), user_id uuid not null, portfolio_id uuid, transaction_currency text, transaction_date date, action text, shares numeric, price numeric, fee_amount numeric, cash_used numeric, settles_to_cash boolean, notes text, security_listing_id uuid);
                create table public.securities(id uuid primary key, security_type_code text);
                create table public.security_listings(id uuid primary key, security_id uuid, symbol text);
                create table public.portfolio_cash_withdrawals(id uuid primary key default gen_random_uuid(), notes text, user_id uuid, portfolio_id uuid, currency text, withdrawal_date date, cash_adjustment numeric, amount numeric, fee_amount numeric);
                grant select on public.transactions,public.portfolio_cash_withdrawals,public.securities,public.security_listings to authenticated;
                """, db)) await setup.ExecuteNonQueryAsync();
            var root = new DirectoryInfo(AppContext.BaseDirectory);
            while (root is not null && !Directory.Exists(Path.Combine(root.FullName, "supabase", "migrations"))) root = root.Parent;
            Assert.NotNull(root);
            var path = Directory.GetFiles(Path.Combine(root.FullName, "supabase", "migrations"), "*_money_market_funds.sql").Single();
            await using (var migration = new NpgsqlCommand(await File.ReadAllTextAsync(path), db)) await migration.ExecuteNonQueryAsync();
            var labelsPath = Directory.GetFiles(Path.Combine(root.FullName, "supabase", "migrations"), "*_money_market_account_labels.sql").Single();
            await using (var migration = new NpgsqlCommand(await File.ReadAllTextAsync(labelsPath), db)) await migration.ExecuteNonQueryAsync();
            var owner = Guid.NewGuid(); var other = Guid.NewGuid(); var portfolio = Guid.NewGuid(); var position = Guid.NewGuid(); var request = Guid.NewGuid();
            await using (var seed = new NpgsqlCommand("insert into auth.users values ($1),($2)", db))
            {
                seed.Parameters.AddWithValue(owner); seed.Parameters.AddWithValue(other);
                await seed.ExecuteNonQueryAsync();
            }
            await using (var seedPortfolio = new NpgsqlCommand("insert into public.portfolios(id,user_id) values ($1,$2)", db))
            {
                seedPortfolio.Parameters.AddWithValue(portfolio); seedPortfolio.Parameters.AddWithValue(owner);
                await seedPortfolio.ExecuteNonQueryAsync();
            }
            await using var source = new AppDataSource(builder.ConnectionString);
            const string insertPosition = "insert into public.money_market_positions (id,user_id,portfolio_id,isin,provider,account_label,opening_date,opening_net_contributions,opening_balance) values ($1,$2,$3,'IE000H9J0QX4','revolut','Personal','2026-12-17',10000,10000)";
            const string insertEvent = "insert into public.money_market_position_events (position_id,user_id,event_date,kind,amount,previous_estimated_balance,request_id) values ($1,$2,'2026-12-18','reconcile',10006,10005,$3)";
            async Task<object?> Execute(Guid user, string sql, params object[] values) => await source.ExecuteAsUserAsync(user, async (c, tx, ct) =>
            {
                await using var command = new NpgsqlCommand(sql, c, tx);
                foreach (var value in values) command.Parameters.AddWithValue(value);
                return await command.ExecuteScalarAsync(ct);
            });
            await Execute(owner, insertPosition, position, owner, portfolio);
            await Execute(owner, "insert into public.money_market_subscription_history(position_id,user_id,effective_date,plan) values ($1,$2,'2026-12-17','premium')", position, owner);
            Assert.Equal(0L, await Execute(other, "select count(*) from public.money_market_positions"));
            Assert.Equal(3L, await Execute(other, "select count(*) from public.money_market_funds"));
            var cross = await Assert.ThrowsAsync<PostgresException>(() => Execute(other, insertPosition, Guid.NewGuid(), other, portfolio));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, cross.SqlState);
            await Execute(owner, insertEvent, position, owner, request);
            Assert.Equal(1m, await Execute(owner, "select reconciliation_adjustment from public.money_market_position_events"));
            Assert.Equal(0L, await Execute(other, "select count(*) from public.money_market_position_events"));
            var duplicate = await Assert.ThrowsAsync<PostgresException>(() => Execute(owner, insertEvent, position, owner, request));
            Assert.Equal(PostgresErrorCodes.UniqueViolation, duplicate.SqlState);
            var immutable = await Assert.ThrowsAsync<PostgresException>(() => Execute(owner, "update public.money_market_position_events set amount=1"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, immutable.SqlState);
            var shared = await Assert.ThrowsAsync<PostgresException>(() => Execute(owner, "delete from public.money_market_fee_history"));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, shared.SqlState);
            // Exercise the real store for a second user/portfolio so the direct audit fixture does not interfere.
            var otherPortfolio = Guid.NewGuid();
            await using (var seedOther = new NpgsqlCommand("insert into public.portfolios(id,user_id) values ($1,$2)", db))
            {
                seedOther.Parameters.AddWithValue(otherPortfolio); seedOther.Parameters.AddWithValue(other);
                await seedOther.ExecuteNonQueryAsync();
            }
            var store = new MoneyMarketStore(source,new MoneyMarketTestTimeProvider());
            var id = Guid.NewGuid();
            var input = new MoneyMarketCreate(id,otherPortfolio,"USD","Test",MoneyMarketPlan.Premium,new DateOnly(2026,12,17),10000m,10000m,0m,3.65m);
            Assert.Equal(id,await store.CreateAsync(other,input,default));
            Assert.Equal(id,await store.CreateAsync(other,input,default));
            var view = Assert.Single(await store.ListAsync(other,default));
            Assert.Equal(10003m,view.Valuation.Balance);
            var mutation = new MoneyMarketMutation(Guid.NewGuid(),MoneyMarketEventKind.Reconcile,new DateOnly(2026,12,20),10006m,6m,"test");
            var reconciled = await store.AddEventAsync(other,id,mutation,default);
            Assert.Equal(10006m,reconciled.Valuation.Balance);
            Assert.Equal(10000m,reconciled.Valuation.NetContributions);
            Assert.Equal(3m,Assert.Single(reconciled.Events).Adjustment);
            Assert.Single((await store.AddEventAsync(other,id,mutation,default)).Events);
            await Assert.ThrowsAsync<KeyNotFoundException>(()=>store.AddEventAsync(owner,id,mutation,default));
            var deposit = new MoneyMarketMutation(Guid.NewGuid(), MoneyMarketEventKind.Deposit, new DateOnly(2026,12,20), 50m, null, null, 50m);
            await Assert.ThrowsAnyAsync<InvalidOperationException>(() => store.AddEventAsync(other,id,deposit,default));
            // Withdrawal into tracked cash finances a later fund deposit, without an external flow.
            var withdrawal = new MoneyMarketMutation(Guid.NewGuid(), MoneyMarketEventKind.Withdrawal, new DateOnly(2026,12,20), 100m, null, null, 100m);
            await store.AddEventAsync(other,id,withdrawal,default);
            var cashQueries = new PortfolioCashQueries(source);
            var cash = Assert.Single(await cashQueries.ListAsync(other,new DateOnly(2026,12,20)));
            Assert.Equal(100m,cash.AvailableAmount);
            Assert.Equal(0m,cash.ExternalFlow);
            await store.AddEventAsync(other,id,deposit,default);
            cash = Assert.Single(await cashQueries.ListAsync(other,new DateOnly(2026,12,20)));
            Assert.Equal(50m,cash.AvailableAmount);
            Assert.Equal(0m,cash.ExternalFlow);
            var snapshots = await store.ReadSnapshotsAsync(new DateOnly(2026,12,20),default);
            var snapshot = Assert.Single(snapshots, x => x.UserId == other);
            Assert.Equal(50m,snapshot.CashChange);
            Assert.Equal(0m,snapshot.ExternalFlow);
            Assert.Equal(9956m,snapshot.Position.Valuation.Balance);
            var external = new MoneyMarketMutation(Guid.NewGuid(), MoneyMarketEventKind.Deposit, new DateOnly(2026,12,20), 125m, null, "external");
            await store.AddEventAsync(other,id,external,default);
            var queries = new ActivityQueries(source,new NoSecurityMetadata());
            var filter = new TransactionListFilter(null,null,false,null,null,null,null,null,null);
            var history = await queries.ListAsync(other,new ActivityListFilter(filter));
            Assert.Equal(5,history.Count);
            Assert.All(history.Rows, row => { Assert.Equal("money_market",row.Kind); Assert.Equal(id,row.FundPositionId); Assert.Null(row.Security); });
            var initial = Assert.Single(history.Rows, row => row.Action == "mmf_opening");
            Assert.Equal(10000m,initial.Amount);
            Assert.Equal(3m,Assert.Single(history.Rows, row => row.Action == "mmf_reconcile").FundAdjustment);
            Assert.Equal(100m,Assert.Single(history.Rows, row => row.Action == "mmf_withdrawal").FundCashAmount);
            Assert.Equal(125m,Assert.Single(history.Rows, row => row.Action == "mmf_deposit" && row.FundCashAmount == 0m).Amount);
            var filtered = await queries.ListAsync(other,new ActivityListFilter(filter with { Ticker = "Revolut Test", AssetType = "money_market", Currency = "USD", PortfolioId = otherPortfolio, Limit = 2, Offset = 1 }));
            Assert.Equal(5,filtered.Count);
            Assert.Equal(history.Rows.Skip(1).Take(2).Select(row=>row.Id),filtered.Rows.Select(row=>row.Id));
            Assert.Equal(0,(await queries.ListAsync(owner,new ActivityListFilter(filter with { PortfolioId = otherPortfolio }))).Count);

            // Account labels are editable metadata; balances, opening checkpoints and audit history are preserved.
            var beforeRename = Assert.Single(await store.ListAsync(other, default));
            Assert.Equal("Revolut Lela", await store.RenameAsync(other, id, new(" Revolut Lela "), default));
            var renamed = Assert.Single(await store.ListAsync(other, default));
            Assert.Equal("Revolut Lela", renamed.AccountLabel);
            Assert.Equal(beforeRename.Valuation.Balance, renamed.Valuation.Balance);
            Assert.Equal(beforeRename.Valuation.TotalEarnings, renamed.Valuation.TotalEarnings);
            Assert.Equal(beforeRename.OpeningDate, renamed.OpeningDate);
            Assert.Equal(beforeRename.Events.ToArray(), renamed.Events.ToArray());
            Assert.Equal(5, (await queries.ListAsync(other, new ActivityListFilter(filter with { Ticker = "Revolut Lela" }))).Count);
            await Assert.ThrowsAsync<KeyNotFoundException>(() => store.RenameAsync(owner, id, new("Other account"), default));
            Assert.Null(await Execute(owner, "update public.money_market_positions set account_label='Other account' where id=$1 returning account_label", id));
            await Assert.ThrowsAsync<ArgumentException>(() => store.RenameAsync(other, id, new("  "), default));
            var openingImmutable = await Assert.ThrowsAsync<PostgresException>(() => Execute(other, "update public.money_market_positions set opening_balance=1 where id=$1", id));
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, openingImmutable.SqlState);
            await store.CreateAsync(other, input with { Id = Guid.NewGuid(), AccountLabel = "Revolut Makis" }, default);
            var duplicateLabel = await Assert.ThrowsAsync<PostgresException>(() => store.RenameAsync(other, id, new("Revolut Makis"), default));
            Assert.Equal(PostgresErrorCodes.UniqueViolation, duplicateLabel.SqlState);
            Assert.Equal("Revolut Lela", Assert.Single(await store.ListAsync(other, default), fund => fund.Id == id).AccountLabel);

            // Quotes are available without owning a position; use only observations up to the requested date.
            await using (var quoteSeed = new NpgsqlCommand("""
                insert into public.money_market_fund_yields(isin, valuation_date, daily_factor, source, estimated)
                values ('IE000H9J0QX4','2026-05-13',0.00012,'test',false),
                       ('IE000H9J0QX4','2026-05-15',0.00020,'test',false)
                on conflict (isin, valuation_date) do update set daily_factor=excluded.daily_factor, estimated=false
                """, db)) await quoteSeed.ExecuteNonQueryAsync();
            var quotes = await store.QuoteAsync(owner,new DateOnly(2026,5,14),default);
            var premium = Assert.Single(quotes,q => q.Currency == "USD" && q.Plan == MoneyMarketPlan.Premium);
            var metal = Assert.Single(quotes,q => q.Currency == "USD" && q.Plan == MoneyMarketPlan.Metal);
            Assert.Equal(3.63m,decimal.Round(premium.NetApy, 2));
            Assert.Equal(3.88m,decimal.Round(metal.NetApy, 2));
            Assert.Equal(new DateOnly(2026,5,13),premium.RateDate);
            Assert.True(premium.Estimated);
            var sameDay = Assert.Single(await store.QuoteAsync(other,new DateOnly(2026,5,13),default),q => q.Currency == "USD" && q.Plan == MoneyMarketPlan.Premium);
            Assert.False(sameDay.Estimated);

            if (Environment.GetEnvironmentVariable("MONEY_MARKET_TEST_LIVE_FIDELITY") == "true")
            {
                // Explicit opt-in; this writes only to the dedicated disposable test database.
                using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
                using var cache = new FidelityRefreshCache();
                var provider = new FidelityYieldProvider(http, source, TimeProvider.System, cache);
                var result = await provider.RefreshAsync(default);
                Assert.Empty(result.Warnings);
                Assert.True(result.Observations >= 3);
                Assert.Equal(3L, await Execute(other,"select count(distinct isin) from public.money_market_fund_yields"));
                Assert.Equal(result,await provider.RefreshAsync(default));
            }




        }
        finally
        {
            await using var drop = new NpgsqlCommand($"drop database {database} with (force)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }
    private sealed class NoSecurityMetadata : ISecurityMetadataQueries
    {
        public Task<IReadOnlyDictionary<Guid,SecurityMetadataView>> GetByListingIdsAsync(Guid userId, IReadOnlyCollection<Guid> listingIds, CancellationToken cancellationToken = default)
        {
            Assert.Empty(listingIds);
            return Task.FromResult<IReadOnlyDictionary<Guid,SecurityMetadataView>>(new Dictionary<Guid,SecurityMetadataView>());
        }
    }
}

internal sealed class MoneyMarketTestTimeProvider : TimeProvider
{
    public override DateTimeOffset GetUtcNow() => new(2026,12,20,12,0,0,TimeSpan.Zero);
}

public sealed class MoneyMarketDatabaseFactAttribute : FactAttribute
{
    public MoneyMarketDatabaseFactAttribute()
    {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MONEY_MARKET_TEST_DATABASE")))
            Skip = "Set MONEY_MARKET_TEST_DATABASE to a disposable PostgreSQL server.";
    }
}
