using Npgsql;
using NpgsqlTypes;
using PortfolioTerminal.Data;
using PortfolioTerminal.Portfolio.Cash;

namespace PortfolioTerminal.Portfolio.MoneyMarket;

public sealed record MoneyMarketCreate(Guid Id, Guid PortfolioId, string Currency, string AccountLabel,
    MoneyMarketPlan Plan, DateOnly Date, decimal NetContributions, decimal Balance, decimal? PendingEarnings,
    decimal? NetApy);
public sealed record MoneyMarketMutation(Guid RequestId, MoneyMarketEventKind Kind, DateOnly Date,
    decimal Amount, decimal? PendingEarnings, string? Notes, decimal CashAmount = 0m);
public sealed record MoneyMarketPlanInput(DateOnly Date, MoneyMarketPlan Plan);
public sealed record MoneyMarketRateInput(DateOnly Date, decimal NetApy);
public sealed record MoneyMarketAccountLabelInput(string? AccountLabel);
public sealed record MoneyMarketPositionView(Guid Id, Guid PortfolioId, string PortfolioName, string Currency, string AccountLabel,
    MoneyMarketPlan Plan, DateOnly OpeningDate, MoneyMarketValuation Valuation, decimal? NetApy, DateOnly? RateDate,
    bool EstimatedRate, IReadOnlyList<MoneyMarketEventView> Events);
public sealed record MoneyMarketEventView(Guid Id, DateOnly Date, long Sequence, MoneyMarketEventKind Kind,
    decimal Amount, decimal? PendingEarnings, decimal? PreviousBalance, decimal? Adjustment, string? Notes, decimal CashAmount = 0m);

public sealed record MoneyMarketQuote(string Currency, MoneyMarketPlan Plan, decimal NetApy, DateOnly RateDate, bool Estimated);

public sealed record MoneyMarketSnapshot(Guid UserId, MoneyMarketPositionView Position, decimal CashChange, decimal ExternalFlow);

public interface IMoneyMarketSnapshotReader
{
    Task<IReadOnlyList<MoneyMarketSnapshot>> ReadSnapshotsAsync(DateOnly valuationDate, CancellationToken ct);
}

public sealed class MoneyMarketStore(AppDataSource dataSource, TimeProvider timeProvider) : IMoneyMarketSnapshotReader
{
    private static readonly TimeZoneInfo Athens = TimeZoneInfo.FindSystemTimeZoneById("Europe/Athens");
    private DateOnly Today => DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(timeProvider.GetUtcNow(), Athens).DateTime);
    private sealed record Position(Guid Id, Guid UserId, Guid PortfolioId, string PortfolioName, string Isin, string Currency,
        string Label, MoneyMarketOpening Opening);
    private sealed record State(Position Position, MoneyMarketEventView[] Events, MoneyMarketPlanChange[] Plans,
        MoneyMarketRateResolver Rates)
    {
        public MoneyMarketValuation Valuation(DateOnly date) => MoneyMarketCalculator.Calculate(Position.Opening,
            Events.Select(e => new MoneyMarketEvent(e.Id, e.Date, e.Sequence, e.Kind, e.Amount, e.PendingEarnings)),
            date, Rates.Resolve, IsBusinessDay);
    }

    public Task<IReadOnlyList<MoneyMarketPositionView>> ListAsync(Guid user, CancellationToken ct) =>
        dataSource.ExecuteAsUserReadOnlyAsync<IReadOnlyList<MoneyMarketPositionView>>(user, async (db, tx, token) =>
        {
            var positions = await ReadPositions(db, tx, user, null, token).ConfigureAwait(false);
            var views = new List<MoneyMarketPositionView>();
            foreach (var p in positions) views.Add(ToView(await ReadState(db, tx, p, token).ConfigureAwait(false), Today));
            return views;
        }, ct);

    public Task<IReadOnlyList<MoneyMarketSnapshot>> ReadSnapshotsAsync(DateOnly valuationDate, CancellationToken ct) =>
        dataSource.ExecuteAsSystemAsync<IReadOnlyList<MoneyMarketSnapshot>>(async (db, tx, token) =>
        {
            if (!await MoneyMarketCashLedger.IsAvailableAsync(db, tx, token).ConfigureAwait(false)) return [];
            var positions = await ReadPositions(db, tx, null, null, token).ConfigureAwait(false);
            var result = new List<MoneyMarketSnapshot>();
            foreach (var p in positions.Where(p => p.Opening.Date <= valuationDate))
            {
                var view = ToView(await ReadState(db, tx, p, token).ConfigureAwait(false), valuationDate);
                var movements = view.Events.Where(e => e.Kind != MoneyMarketEventKind.Reconcile);
                var cash = movements.Sum(e => e.Kind == MoneyMarketEventKind.Deposit ? -e.CashAmount : e.CashAmount);
                var external = movements.Where(e => e.Date == valuationDate).Sum(e =>
                    e.Kind == MoneyMarketEventKind.Deposit ? e.Amount - e.CashAmount : -(e.Amount - e.CashAmount));
                // Imported opening balance is a baseline addition, not newly earned income.
                if (p.Opening.Date == valuationDate) external += p.Opening.Balance;
                result.Add(new(p.UserId, view, cash, external));
            }
            return result;
        }, ct);

    public Task<IReadOnlyList<MoneyMarketQuote>> QuoteAsync(Guid user, DateOnly date, CancellationToken ct)
    {
        if (date > Today || date < Today.AddYears(-10)) throw new ArgumentException("Invalid quote date.");
        return dataSource.ExecuteAsUserReadOnlyAsync<IReadOnlyList<MoneyMarketQuote>>(user, async (db, tx, token) =>
        {
            // Same date selection and annualization as MoneyMarketRateResolver; no manual position rates.
            await using var cmd = Command(db, tx, """
                select f.currency, fee.plan, y.daily_factor, fee.annual_fee, y.valuation_date, y.estimated
                from public.money_market_funds f
                cross join lateral (
                    select distinct on (plan) plan, annual_fee
                    from public.money_market_fee_history
                    where provider='revolut' and currency=f.currency and effective_date <= $1
                    order by plan, effective_date desc
                ) fee
                cross join lateral (
                    select daily_factor, valuation_date, estimated from public.money_market_fund_yields
                    where isin=f.isin and valuation_date <= $1 order by valuation_date desc limit 1
                ) y
                order by f.currency, fee.plan
                """, (NpgsqlDbType.Date, date));
            await using var reader = await cmd.ExecuteReaderAsync(token).ConfigureAwait(false);
            var quotes = new List<MoneyMarketQuote>();
            while (await reader.ReadAsync(token).ConfigureAwait(false))
            {
                var sourceDate = reader.GetFieldValue<DateOnly>(4);
                var netApy = (reader.GetDecimal(2) - reader.GetDecimal(3) / 365m) * 365m * 100m;
                quotes.Add(new(reader.GetString(0), Enum.Parse<MoneyMarketPlan>(reader.GetString(1), true), netApy,
                    sourceDate, reader.GetBoolean(5) || sourceDate != date));
            }
            return quotes;
        }, ct);
    }

    public Task<Guid> CreateAsync(Guid user, MoneyMarketCreate input, CancellationToken ct) =>
        dataSource.ExecuteAsUserAsync(user, async (db, tx, token) =>
        {
            if (input.Id == Guid.Empty || input.PortfolioId == Guid.Empty || string.IsNullOrWhiteSpace(input.AccountLabel) || input.AccountLabel.Trim().Length > 100 ||
                !Enum.IsDefined(input.Plan) || input.Date > Today || input.Date < Today.AddYears(-10) ||
                !ValidAmount(input.Balance) || Math.Abs(input.NetContributions) > 1_000_000_000m ||
                input.PendingEarnings < 0 || input.PendingEarnings > input.Balance || input.NetApy is < -100m or > 100m)
                throw new ArgumentException("Invalid opening position.");
            var isin = input.Currency switch { "USD" => "IE000H9J0QX4", "EUR" => "IE000AZVL3K0", "GBP" => "IE0002RUHW32", _ => throw new ArgumentException("Select EUR, USD or GBP.") };
            await PortfolioAccountingGuard.LockUserAsync(db, tx, user, token).ConfigureAwait(false);
            await using var owned = Command(db, tx, "select exists(select 1 from public.portfolios where id=$1 and user_id=$2)", (NpgsqlDbType.Uuid,input.PortfolioId),(NpgsqlDbType.Uuid,user));
            if (!(bool)(await owned.ExecuteScalarAsync(token).ConfigureAwait(false))!) throw new KeyNotFoundException("Portfolio not found.");
            var existing = await ReadPositions(db, tx, user, input.Id, token).ConfigureAwait(false);
            if (existing.Count > 0) return input.Id;
            await using var cmd = Command(db, tx, """
                insert into public.money_market_positions (id,user_id,portfolio_id,isin,provider,account_label,opening_date,opening_net_contributions,opening_balance,opening_pending_earnings)
                values ($1,$2,$3,$4,'revolut',$5,$6,$7,$8,$9)
                """, (NpgsqlDbType.Uuid,input.Id),(NpgsqlDbType.Uuid,user),(NpgsqlDbType.Uuid,input.PortfolioId),(NpgsqlDbType.Text,isin),
                (NpgsqlDbType.Text,input.AccountLabel.Trim()),(NpgsqlDbType.Date,input.Date),(NpgsqlDbType.Numeric,input.NetContributions),(NpgsqlDbType.Numeric,input.Balance),(NpgsqlDbType.Numeric,input.PendingEarnings));
            await cmd.ExecuteNonQueryAsync(token).ConfigureAwait(false);
            await AddPlan(db,tx,user,input.Id,input.Date,input.Plan,token).ConfigureAwait(false);
            if (input.NetApy.HasValue) await AddRate(db,tx,user,input.Id,input.Date,input.Plan,input.NetApy.Value,token).ConfigureAwait(false);
            return input.Id;
        }, ct);

    public Task<MoneyMarketPositionView> AddEventAsync(Guid user, Guid id, MoneyMarketMutation input, CancellationToken ct) =>
        ChangeAsync(user,id, async (db,tx,state,token) =>
        {
            if (input.RequestId == Guid.Empty || !Enum.IsDefined(input.Kind) || !ValidAmount(input.Amount) || input.PendingEarnings < 0 || input.PendingEarnings > input.Amount ||
                input.CashAmount < 0 || decimal.Round(input.CashAmount, 2) != input.CashAmount || input.CashAmount > input.Amount || (input.Kind == MoneyMarketEventKind.Reconcile && input.CashAmount != 0) ||
                input.Date <= state.Position.Opening.Date || input.Date > Today || input.Notes?.Length > 500)
                throw new ArgumentException("Invalid event. Settlement must be after the opening date and not in the future.");
            // Append-only history: avoid retroactive changes that silently alter later reconciliation audit records.
            await using var duplicate = Command(db,tx,"select exists(select 1 from public.money_market_position_events where position_id=$1 and request_id=$2)",(NpgsqlDbType.Uuid,id),(NpgsqlDbType.Uuid,input.RequestId));
            if ((bool)(await duplicate.ExecuteScalarAsync(token).ConfigureAwait(false))!) return;
            if (state.Events.Any(e => e.Date > input.Date)) throw new ArgumentException("Record events in settlement-date order.");
            var before = state.Valuation(input.Date);
            await using var cmd = Command(db,tx,"""
                insert into public.money_market_position_events(position_id,user_id,event_date,kind,amount,pending_earnings,previous_estimated_balance,request_id,notes,cash_amount)
                values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                """,(NpgsqlDbType.Uuid,id),(NpgsqlDbType.Uuid,user),(NpgsqlDbType.Date,input.Date),(NpgsqlDbType.Text,input.Kind.ToString().ToLowerInvariant()),
                (NpgsqlDbType.Numeric,input.Amount),(NpgsqlDbType.Numeric,input.PendingEarnings),(NpgsqlDbType.Numeric,input.Kind == MoneyMarketEventKind.Reconcile ? before.Balance : null),
                (NpgsqlDbType.Uuid,input.RequestId),(NpgsqlDbType.Text,input.Notes),(NpgsqlDbType.Numeric,input.CashAmount));
            await cmd.ExecuteNonQueryAsync(token).ConfigureAwait(false);
            if (input.CashAmount != 0) await PortfolioAccountingGuard.ValidateCashAsync(db,tx,user,token).ConfigureAwait(false);
        },ct);

    public Task<MoneyMarketPositionView> ChangePlanAsync(Guid user, Guid id, MoneyMarketPlanInput input, CancellationToken ct) =>
        ChangeAsync(user,id, async (db,tx,state,token) =>
        {
            if (!Enum.IsDefined(input.Plan) || input.Date <= state.Plans.Max(x => x.Date) || input.Date > Today || input.Date <= state.Valuation(Today).LastConfirmation)
                throw new ArgumentException("Plan changes must follow the latest plan and confirmation dates, and cannot be future dated.");
            await AddPlan(db,tx,user,id,input.Date,input.Plan,token).ConfigureAwait(false);
        },ct);

    public Task<MoneyMarketPositionView> SetRateAsync(Guid user, Guid id, MoneyMarketRateInput input, CancellationToken ct) =>
        ChangeAsync(user,id,async (db,tx,state,token) =>
        {
            if (input.NetApy is < -100m or > 100m || input.Date < state.Position.Opening.Date || input.Date > Today || input.Date < state.Valuation(Today).LastConfirmation)
                throw new ArgumentException("Invalid APY or effective date.");
            var plan = state.Plans.Where(x => x.Date <= input.Date).MaxBy(x => x.Date)!.Plan;
            await AddRate(db,tx,user,id,input.Date,plan,input.NetApy,token).ConfigureAwait(false);
        },ct);

    public Task<string> RenameAsync(Guid user, Guid id, MoneyMarketAccountLabelInput input, CancellationToken ct) =>
        dataSource.ExecuteAsUserAsync(user, async (db, tx, token) =>
        {
            var label = input.AccountLabel?.Trim();
            if (string.IsNullOrEmpty(label) || label.Length > 100)
                throw new ArgumentException("Account label must contain between 1 and 100 characters.");

            await PortfolioAccountingGuard.LockUserAsync(db, tx, user, token).ConfigureAwait(false);
            await using var cmd = Command(db, tx, """
                update public.money_market_positions
                set account_label = $1
                where id = $2 and user_id = $3
                returning account_label
                """, (NpgsqlDbType.Text, label), (NpgsqlDbType.Uuid, id), (NpgsqlDbType.Uuid, user));
            return await cmd.ExecuteScalarAsync(token).ConfigureAwait(false) as string
                ?? throw new KeyNotFoundException("Fund not found.");
        }, ct);

    private Task<MoneyMarketPositionView> ChangeAsync(Guid user, Guid id,
        Func<NpgsqlConnection,NpgsqlTransaction,State,CancellationToken,Task> mutation, CancellationToken ct) =>
        dataSource.ExecuteAsUserAsync(user, async (db,tx,token) =>
        {
            await PortfolioAccountingGuard.LockUserAsync(db,tx,user,token).ConfigureAwait(false);
            var position = (await ReadPositions(db,tx,user,id,token).ConfigureAwait(false)).SingleOrDefault() ?? throw new KeyNotFoundException("Fund not found.");
            var state = await ReadState(db,tx,position,token).ConfigureAwait(false);
            await mutation(db,tx,state,token).ConfigureAwait(false);
            // Replaying the whole history before transaction commit rejects impossible withdrawals.
            return ToView(await ReadState(db,tx,position,token).ConfigureAwait(false),Today);
        },ct);

    private static async Task<List<Position>> ReadPositions(NpgsqlConnection db,NpgsqlTransaction tx,Guid? user,Guid? id,CancellationToken ct)
    {
        await using var cmd = Command(db,tx,"""
            select p.id,p.portfolio_id,b.name,p.isin,f.currency,p.account_label,p.opening_date,p.opening_net_contributions,p.opening_balance,p.opening_pending_earnings,p.user_id
            from public.money_market_positions p join public.portfolios b on b.id=p.portfolio_id join public.money_market_funds f on f.isin=p.isin
            where ($1::uuid is null or p.user_id=$1) and ($2::uuid is null or p.id=$2) order by b.name,f.currency,p.account_label
            """,(NpgsqlDbType.Uuid,user),(NpgsqlDbType.Uuid,id));
        await using var r=await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        var rows=new List<Position>();
        while(await r.ReadAsync(ct).ConfigureAwait(false)) rows.Add(new(r.GetGuid(0),r.GetGuid(10),r.GetGuid(1),r.GetString(2),r.GetString(3),r.GetString(4),r.GetString(5),
            new(r.GetFieldValue<DateOnly>(6),r.GetDecimal(7),r.GetDecimal(8),NullableDecimal(r,9))));
        return rows;
    }

    private static async Task<State> ReadState(NpgsqlConnection db,NpgsqlTransaction tx,Position p,CancellationToken ct)
    {
        var events=new List<MoneyMarketEventView>(); var plans=new List<MoneyMarketPlanChange>(); var manual=new List<MoneyMarketManualRate>(); var fees=new List<MoneyMarketFee>(); var yields=new List<MoneyMarketYield>();
        await using var batch = new NpgsqlBatch(db,tx);
        void Add(string sql, object value)
        {
            var command = new NpgsqlBatchCommand(sql);
            command.Parameters.AddWithValue(value);
            batch.BatchCommands.Add(command);
        }
        Add("select id,event_date,sequence,kind,amount,pending_earnings,previous_estimated_balance,reconciliation_adjustment,notes,cash_amount from public.money_market_position_events where position_id=$1 order by event_date,sequence",p.Id);
        Add("select effective_date,plan from public.money_market_subscription_history where position_id=$1",p.Id);
        Add("select effective_date,plan,annual_net_rate from public.money_market_manual_rates where position_id=$1",p.Id);
        Add("select effective_date,plan,annual_fee from public.money_market_fee_history where provider='revolut' and currency=$1",p.Currency);
        Add("select valuation_date,daily_factor,estimated from public.money_market_fund_yields where isin=$1",p.Isin);
        await using var r=await batch.ExecuteReaderAsync(ct).ConfigureAwait(false);
        while(await r.ReadAsync(ct).ConfigureAwait(false)) events.Add(new(r.GetGuid(0),r.GetFieldValue<DateOnly>(1),r.GetInt64(2),Enum.Parse<MoneyMarketEventKind>(r.GetString(3),true),r.GetDecimal(4),NullableDecimal(r,5),NullableDecimal(r,6),NullableDecimal(r,7),r.IsDBNull(8)?null:r.GetString(8),r.GetDecimal(9)));
        await r.NextResultAsync(ct).ConfigureAwait(false);
        while(await r.ReadAsync(ct).ConfigureAwait(false)) plans.Add(new(r.GetFieldValue<DateOnly>(0),Enum.Parse<MoneyMarketPlan>(r.GetString(1),true)));
        await r.NextResultAsync(ct).ConfigureAwait(false);
        while(await r.ReadAsync(ct).ConfigureAwait(false)) manual.Add(new(r.GetFieldValue<DateOnly>(0),Enum.Parse<MoneyMarketPlan>(r.GetString(1),true),r.GetDecimal(2)));
        await r.NextResultAsync(ct).ConfigureAwait(false);
        while(await r.ReadAsync(ct).ConfigureAwait(false)) fees.Add(new(r.GetFieldValue<DateOnly>(0),Enum.Parse<MoneyMarketPlan>(r.GetString(1),true),r.GetDecimal(2)));
        await r.NextResultAsync(ct).ConfigureAwait(false);
        while(await r.ReadAsync(ct).ConfigureAwait(false)) yields.Add(new(r.GetFieldValue<DateOnly>(0),r.GetDecimal(1),r.GetBoolean(2)));
        return new(p,[..events],[..plans],new(yields,plans,fees,manual));
    }

    private static async Task AddPlan(NpgsqlConnection db,NpgsqlTransaction tx,Guid user,Guid id,DateOnly date,MoneyMarketPlan plan,CancellationToken ct)
    {
        await using var cmd=Command(db,tx,"insert into public.money_market_subscription_history(position_id,user_id,effective_date,plan) values ($1,$2,$3,$4)", (NpgsqlDbType.Uuid,id),(NpgsqlDbType.Uuid,user),(NpgsqlDbType.Date,date),(NpgsqlDbType.Text,plan.ToString().ToLowerInvariant()));
        await cmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }
    private static async Task AddRate(NpgsqlConnection db,NpgsqlTransaction tx,Guid user,Guid id,DateOnly date,MoneyMarketPlan plan,decimal apy,CancellationToken ct)
    {
        await using var cmd=Command(db,tx,"insert into public.money_market_manual_rates(position_id,user_id,effective_date,plan,annual_net_rate) values ($1,$2,$3,$4,$5)",(NpgsqlDbType.Uuid,id),(NpgsqlDbType.Uuid,user),(NpgsqlDbType.Date,date),(NpgsqlDbType.Text,plan.ToString().ToLowerInvariant()),(NpgsqlDbType.Numeric,apy/100m));
        await cmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }
    private static MoneyMarketPositionView ToView(State state,DateOnly date)
    {
        var p=state.Position; var rate=state.Rates.Resolve(date); var plan=state.Plans.Where(x=>x.Date<=date).MaxBy(x=>x.Date)?.Plan ?? throw new InvalidOperationException("Missing subscription plan.");
        return new(p.Id,p.PortfolioId,p.PortfolioName,p.Currency,p.Label,plan,p.Opening.Date,state.Valuation(date),rate?.Factor*365m*100m,rate?.SourceDate,rate?.Estimated??true,state.Events.Where(e => e.Date <= date).ToArray());
    }
    private static NpgsqlCommand Command(NpgsqlConnection db,NpgsqlTransaction tx,string sql,params (NpgsqlDbType Type,object? Value)[] parameters)
    {
        var cmd=new NpgsqlCommand(sql,db,tx); foreach(var (type,value) in parameters) cmd.Parameters.Add(new NpgsqlParameter{NpgsqlDbType=type,Value=value??DBNull.Value}); return cmd;
    }
    private static decimal? NullableDecimal(NpgsqlDataReader reader,int index)=>reader.IsDBNull(index)?null:reader.GetDecimal(index);
    private static bool ValidAmount(decimal amount)=>amount is >=0m and <=1_000_000_000m;
    // Calendar currently estimates business days: weekends and fixed New Year/Christmas bank holidays.
    private static bool IsBusinessDay(DateOnly date)=>date.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday) && !(date.Month==1 && date.Day==1) && !(date.Month==12 && date.Day is 25 or 26);
}
