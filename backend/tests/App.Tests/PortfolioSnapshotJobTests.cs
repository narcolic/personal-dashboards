using System.Globalization;
using System.Text.Json;
using PortfolioTerminal.Portfolio.MarketData;
using PortfolioTerminal.Portfolio.MoneyMarket;
using PortfolioTerminal.Portfolio.Snapshots;

namespace PortfolioTerminal.Tests;

public sealed class PortfolioSnapshotJobTests
{
    [Theory]
    [InlineData("2026-10-16T21:00:05Z", "2026-10-16")]
    [InlineData("2026-12-31T22:15:00Z", "2026-12-31")]
    [InlineData("2026-03-28T22:00:00Z", "2026-03-28")]
    [InlineData("2026-03-29T21:00:00Z", "2026-03-29")]
    [InlineData("2026-10-24T21:00:00Z", "2026-10-24")]
    [InlineData("2026-10-25T22:00:00Z", "2026-10-25")]
    public async Task MidnightRunValuesTheDayThatEndedAndExcludesNextDayTransactions(string capturedAt, string day)
    {
        var date = DateOnly.Parse(day, CultureInfo.InvariantCulture);
        var now = DateTimeOffset.Parse(capturedAt, CultureInfo.InvariantCulture);
        var userId = Guid.NewGuid();
        var store = new RecordingStore([
            Transaction(userId, null, 2m, 100m, date) with { FeeAmount = 5m },
            Transaction(userId, null, 50m, 100m, date.AddDays(1)),
        ]);
        var job = new PortfolioSnapshotJob(store,
            new FixedQuoteService(new QuoteLookupResult(
                [new MarketQuote("ABC", "ABC", "ABC", 150m, 145m, "EUR", null, null, null, "ETF")], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new { rates = new { USD = 1m, EUR = 1m } })),
            new FixedTimeProvider(now));

        var result = await job.RunAsync(new PortfolioSnapshotRunRequest());

        Assert.False(result.Skipped);
        var snapshot = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal(date.AddDays(1), snapshot.SnapshotDate); // Stable capture-day storage key.
        Assert.Equal(day, snapshot.QuoteMetadata.GetProperty("valuationDate").GetString());
        Assert.Equal(date, PortfolioSnapshotDates.ValuationDate(snapshot.SnapshotDate, snapshot.SnapshotAt, snapshot.QuoteMetadata));
        Assert.Equal(300m, snapshot.MarketValueEur);
        Assert.Equal(200m, snapshot.CostBasisEur);
        Assert.Equal(200m, snapshot.ExternalFlowEur);
    }

    [Theory]
    [InlineData("2026-10-17", "2026-10-16T21:00:05Z", "{}", "2026-10-16")]
    [InlineData("2027-01-01", "2026-12-31T22:00:05Z", "{}", "2026-12-31")]
    [InlineData("2026-10-17", "2026-10-17T12:00:00Z", "{}", "2026-10-17")]
    [InlineData("2026-10-10", "2026-10-16T21:00:05Z", "{}", "2026-10-10")]
    [InlineData("2026-10-17", "2026-10-16T21:00:05Z", "{\"valuationDate\":\"2026-10-17\"}", "2026-10-17")]
    [InlineData("2026-10-17", "2026-10-16T21:00:05Z", "{\"valuationDate\":\"2026-10-16\"}", "2026-10-16")]
    public void LegacyDatesOnlyShiftForMidnightCaptures(string stored, string capturedAt, string metadata, string expected)
    {
        var json = JsonSerializer.Deserialize<JsonElement>(metadata);
        Assert.Equal(DateOnly.Parse(expected, CultureInfo.InvariantCulture), PortfolioSnapshotDates.ValuationDate(
            DateOnly.Parse(stored, CultureInfo.InvariantCulture), DateTimeOffset.Parse(capturedAt, CultureInfo.InvariantCulture), json));
    }

    [Fact]
    public async Task ForcedRunCalculatesAndUpsertsTotalAndPortfolioSnapshots()
    {
        var userId = Guid.Parse("4d089c0f-9bb8-4d74-b4bf-6048b1b07044");
        var portfolioId = Guid.Parse("df912e75-1c7b-4767-a798-110a636aa3c8");
        var store = new RecordingStore(
        [
            Transaction(userId, portfolioId, 2m, 100m, new DateOnly(2026, 1, 1)) with { FeeAmount = 7m },
            Transaction(userId, portfolioId, 3m, 120m, new DateOnly(2026, 2, 1)) with { FeeAmount = 9m },
        ]);
        var quotes = new FixedQuoteService(new QuoteLookupResult(
        [
            new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", "XETRA", "GER", null, "ETF"),
        ],
        []));
        var fx = new FixedFxRateService(JsonSerializer.SerializeToElement(new
        {
            @base = "USD",
            rates = new { USD = 1m, EUR = 0.8m },
        }));
        var now = new DateTimeOffset(2026, 8, 11, 12, 0, 0, TimeSpan.Zero);
        var job = new PortfolioSnapshotJob(store, quotes, fx, new FixedTimeProvider(now));

        var result = await job.RunAsync(new PortfolioSnapshotRunRequest(
            Force: true,
            Date: new DateOnly(2026, 8, 10)));

        Assert.False(result.Skipped);
        Assert.Equal(2, result.Rows);
        Assert.Equal(1, result.Users);
        Assert.Equal(1, result.Symbols);
        Assert.Equal(2, store.Upserted.Count);

        var total = Assert.Single(store.Upserted, record => record.Scope == "total");
        Assert.Equal(750m, total.MarketValueEur);
        Assert.Equal(937.5m, total.MarketValueUsd);
        Assert.Equal(560m, total.CostBasisEur);
        Assert.Equal(700m, total.CostBasisUsd);
        Assert.Equal(190m, total.UnrealizedEur);
        Assert.Equal(237.5m, total.UnrealizedUsd);
        Assert.Equal(new DateOnly(2026, 8, 10), total.SnapshotDate);

        var portfolio = Assert.Single(store.Upserted, record => record.Scope == "portfolio");
        Assert.Equal(portfolioId, portfolio.PortfolioId);
        Assert.Equal("Main", portfolio.PortfolioName);
    }

    [Fact]
    public async Task CashUsesNetProceedsAndFullRecordedSpendingWhilePnlExcludesFees()
    {
        var userId = Guid.NewGuid();
        var portfolioId = Guid.NewGuid();
        var date = new DateOnly(2026, 8, 10);
        var store = new RecordingStore([
            Transaction(userId, portfolioId, 10m, 100m, new DateOnly(2026, 1, 1)) with { FeeAmount = 10m },
            Transaction(userId, portfolioId, 10m, 120m, date.AddDays(-1), "sell", true) with { FeeAmount = 20m },
            Transaction(userId, portfolioId, 10m, 100m, date, cashUsed: 1050m) with { FeeAmount = 50m },
        ]);
        var job = new PortfolioSnapshotJob(store,
            new FixedQuoteService(new QuoteLookupResult(
                [new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", null, null, null, "ETF")], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new { rates = new { USD = 1m, EUR = 1m } })),
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 10, 22, 0, 0, TimeSpan.Zero)));
        await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true, Date: date));
        var total = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal(1000m, total.CostBasisEur);
        Assert.Equal(130m, total.CashBalanceEur);
        Assert.Equal(1630m, total.TotalValueEur);
        Assert.Equal(700m, total.TotalPnlEur);
        Assert.Equal(0m, total.ExternalFlowEur);
        Assert.Equal(4, total.AccountingVersion);
    }

    [Fact]
    public async Task ScheduledRunOutsideAthensMidnightWindowDoesNotReadOrWriteData()
    {
        var store = new RecordingStore([]);
        var now = new DateTimeOffset(2026, 8, 11, 12, 0, 0, TimeSpan.Zero);
        var job = new PortfolioSnapshotJob(
            store,
            new FixedQuoteService(new QuoteLookupResult([], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new { rates = new { USD = 1m } })),
            new FixedTimeProvider(now));

        var result = await job.RunAsync(new PortfolioSnapshotRunRequest());

        Assert.True(result.Skipped);
        Assert.Equal("outside_athens_midnight_window", result.Reason);
        Assert.Equal(0, store.ReadCount);
        Assert.Empty(store.Upserted);
    }

    [Fact]
    public async Task IncompleteQuoteDataDoesNotWritePartialSnapshot()
    {
        var userId = Guid.Parse("4d089c0f-9bb8-4d74-b4bf-6048b1b07044");
        var store = new RecordingStore(
        [Transaction(userId, null, 1m, 100m, new DateOnly(2026, 1, 1))]);
        var job = new PortfolioSnapshotJob(
            store,
            new FixedQuoteService(new QuoteLookupResult([], [new QuoteFailure("ABC", "Unavailable")])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new { rates = new { USD = 1m } })),
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 11, 12, 0, 0, TimeSpan.Zero)));

        var result = await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true));

        Assert.True(result.Skipped);
        Assert.Equal("incomplete_quote_data", result.Reason);
        Assert.Contains("ABC", result.FailedSymbols);
        Assert.Empty(store.Upserted);
    }

    [Fact]
    public async Task SellRetainsNetCashAndFeeFreeRealizedPnl()
    {
        var userId = Guid.NewGuid();
        var portfolioId = Guid.NewGuid();
        var store = new RecordingStore([
            Transaction(userId, portfolioId, 10m, 100m, new DateOnly(2026, 1, 1)) with { FeeAmount = 10m },
            Transaction(userId, portfolioId, 4m, 150m, new DateOnly(2026, 8, 10), "sell", true) with { FeeAmount = 5m },
        ]);
        var quotes = new FixedQuoteService(new QuoteLookupResult(
            [new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", null, null, null, "ETF")], []));
        var fx = new FixedFxRateService(JsonSerializer.SerializeToElement(new
        {
            @base = "USD",
            rates = new { USD = 1m, EUR = 1m },
        }));
        var job = new PortfolioSnapshotJob(
            store, quotes, fx,
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 10, 22, 0, 0, TimeSpan.Zero)));

        await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true, Date: new(2026, 8, 10)));

        var total = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal(900m, total.MarketValueEur);
        Assert.Equal(595m, total.CashBalanceEur);
        Assert.Equal(1495m, total.TotalValueEur);
        Assert.Equal(200m, total.RealizedEur);
        Assert.Equal(300m, total.UnrealizedEur);
        Assert.Equal(500m, total.TotalPnlEur);
        Assert.Equal(0m, total.ExternalFlowEur);
    }

    [Fact]
    public async Task LaterSameDayPurchasePreservesRealizedSnapshotAndRemainingBasis()
    {
        var userId = Guid.NewGuid();
        var portfolioId = Guid.NewGuid();
        var date = new DateOnly(2026, 8, 10);
        var sale = Transaction(userId, portfolioId, 5m, 120m, date, "sell", true) with
        {
            CreatedAt = new DateTimeOffset(2026, 8, 10, 10, 0, 0, TimeSpan.Zero),
        };
        var buy = Transaction(userId, portfolioId, 5m, 200m, date, cashUsed: 600m) with
        {
            CreatedAt = new DateTimeOffset(2026, 8, 10, 11, 0, 0, TimeSpan.Zero),
        };
        var store = new RecordingStore([
            buy, sale,
            Transaction(userId, portfolioId, 10m, 100m, new DateOnly(2026, 1, 1)),
        ]);
        var job = new PortfolioSnapshotJob(
            store,
            new FixedQuoteService(new QuoteLookupResult(
                [new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", null, null, null, "ETF")], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new
            {
                @base = "USD",
                rates = new { USD = 1m, EUR = 1m },
            })),
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 10, 22, 0, 0, TimeSpan.Zero)));

        await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true, Date: date));

        var total = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal(100m, total.RealizedEur);
        Assert.Equal(1500m, total.CostBasisEur);
        Assert.Equal(0m, total.CashBalanceEur);
    }

    [Theory]
    [InlineData(400, 0, 0, 200, 500, -400)]
    [InlineData(400, 7, 0, 200, 500, -393)]
    [InlineData(650, 7, 50, 0, 550, -643)]
    [InlineData(550, 7, -50, 0, 450, -543)]
    public async Task WithdrawalTracksCashAdjustmentAndNetExternalFlow(
        int amount, int fee, int adjustment, int cash, int totalPnl, int externalFlow)
    {
        var userId = Guid.NewGuid();
        var portfolioId = Guid.NewGuid();
        var date = new DateOnly(2026, 8, 10);
        var store = new RecordingStore(
        [
            Transaction(userId, portfolioId, 10m, 100m, new DateOnly(2026, 1, 1)),
            Transaction(userId, portfolioId, 4m, 150m, date, "sell", true),
        ],
        [
            new SnapshotWithdrawal(Guid.NewGuid(), userId, portfolioId, "Main", "EUR", amount, date, fee, adjustment),
        ]);
        var job = new PortfolioSnapshotJob(
            store,
            new FixedQuoteService(new QuoteLookupResult(
                [new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", null, null, null, "ETF")], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new
            { @base = "USD", rates = new { USD = 1m, EUR = 1m } })),
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 10, 22, 0, 0, TimeSpan.Zero)));

        await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true, Date: date));

        var total = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal((decimal)cash, total.CashBalanceEur);
        Assert.Equal(900m + cash, total.TotalValueEur);
        Assert.Equal((decimal)totalPnl, total.TotalPnlEur);
        Assert.Equal((decimal)externalFlow, total.ExternalFlowEur);
    }

    [Fact]
    public async Task ReinvestingSaleCashIsNotAnExternalFlow()
    {
        var userId = Guid.NewGuid();
        var portfolioId = Guid.NewGuid();
        var snapshotDate = new DateOnly(2026, 8, 10);
        var store = new RecordingStore([
            Transaction(userId, portfolioId, 10m, 100m, new DateOnly(2026, 1, 1)),
            Transaction(userId, portfolioId, 4m, 150m, new DateOnly(2026, 8, 9), "sell", true),
            Transaction(userId, portfolioId, 4m, 125m, snapshotDate, cashUsed: 500m),
        ]);
        var job = new PortfolioSnapshotJob(
            store,
            new FixedQuoteService(new QuoteLookupResult(
                [new MarketQuote("ABC", "ABC", "ABC Fund", 150m, 145m, "EUR", null, null, null, "ETF")], [])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new
            { @base = "USD", rates = new { USD = 1m, EUR = 1m } })),
            new FixedTimeProvider(new DateTimeOffset(2026, 8, 10, 22, 0, 0, TimeSpan.Zero)));

        await job.RunAsync(new PortfolioSnapshotRunRequest(Force: true, Date: snapshotDate));

        var total = Assert.Single(store.Upserted, row => row.Scope == "total");
        Assert.Equal(100m, total.CashBalanceEur);
        Assert.Equal(1600m, total.TotalValueEur);
        Assert.Equal(600m, total.TotalPnlEur);
        Assert.Equal(0m, total.ExternalFlowEur);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task MoneyMarketOnlySnapshotUsesBalanceCashAndSeparateEarnings(bool validFx)
    {
        var user = Guid.NewGuid(); var portfolio = Guid.NewGuid();
        var date = new DateOnly(2026, 12, 20);
        var v = new MoneyMarketValuation(date, 900m, 900m, 10m, 10m, 0m, date, false, 0, 0, 0, []);
        var fund = new MoneyMarketPositionView(Guid.NewGuid(), portfolio, "Main", "GBP", "Personal",
            MoneyMarketPlan.Metal, date.AddDays(-1), v, 4m, date, false, []);
        var store = new RecordingStore([]);
        var fx = validFx ? JsonSerializer.SerializeToElement(new { rates = new { USD = 1m, EUR = 0.8m, GBP = 0.5m } })
            : JsonSerializer.SerializeToElement(new { rates = new { USD = 1m, EUR = 0.8m } });
        var reader = new FixedMoneyMarketReader(new(user, fund, 100m, 0m));
        var job = new PortfolioSnapshotJob(store, new FixedQuoteService(new QuoteLookupResult([], [])),
            new FixedFxRateService(fx), new FixedTimeProvider(new DateTimeOffset(2026,12,20,12,0,0,TimeSpan.Zero)), reader);
        var result = await job.RunAsync(new PortfolioSnapshotRunRequest(Force:true, Date:date));
        Assert.Equal(date, reader.RequestedDate);
        if (!validFx)
        {
            Assert.Equal("incomplete_money_market_fx", result.Reason);
            Assert.Empty(store.Upserted);
            return;
        }
        Assert.False(result.Skipped);
        Assert.Equal(0,result.Symbols);
        var total = Assert.Single(store.Upserted, r => r.Scope == "total");
        Assert.Equal(5,total.AccountingVersion);
        Assert.Equal(1820m,total.MarketValueUsd);
        Assert.Equal(200m,total.CashBalanceUsd);
        Assert.Equal(2020m,total.TotalValueUsd);
        Assert.Equal(0m,total.UnrealizedUsd);
        Assert.Equal(0m,total.RealizedUsd);
        Assert.Equal(20m,total.TotalPnlUsd);
        Assert.Equal(0m,total.ExternalFlowUsd);
        Assert.Equal(20m,total.QuoteMetadata.GetProperty("moneyMarketEarningsUsd").GetDecimal());
    }

    [Fact]
    public async Task DailySnapshotRefreshesRatesAndRevaluesBeforeSaving()
    {
        var date = new DateOnly(2026,12,20);
        var user = Guid.NewGuid(); var portfolio = Guid.NewGuid();
        var before = new MoneyMarketValuation(date,1000m,1000m,0m,0m,0m,date.AddDays(-1),false,0,0,1,[]);
        var fund = new MoneyMarketPositionView(Guid.NewGuid(),portfolio,"Main","USD","Personal",MoneyMarketPlan.Metal,
            date.AddDays(-1),before,null,null,true,[]);
        var reader = new FixedMoneyMarketReader(new(user,fund,0m,0m));
        var refresh = new FixedYieldRefresh(() => reader.Snapshot = new(user,fund with { Valuation = before with { PendingEarnings = 1m, MissingRateDays = 0 } },0m,0m));
        var store = new RecordingStore([]);
        var job = new PortfolioSnapshotJob(store,new FixedQuoteService(new QuoteLookupResult([],[])),
            new FixedFxRateService(JsonSerializer.SerializeToElement(new { rates = new { USD = 1m, EUR = 0.8m } })),
            new FixedTimeProvider(new DateTimeOffset(2026,12,20,22,0,0,TimeSpan.Zero)),reader,refresh);
        var result = await job.RunAsync(new PortfolioSnapshotRunRequest());
        Assert.False(result.Skipped);
        Assert.Equal(1,refresh.Calls);
        Assert.Equal(2,reader.Calls);
        Assert.Equal(date,reader.RequestedDate);
        Assert.Equal(1001m,Assert.Single(store.Upserted,r => r.Scope == "total").MarketValueUsd);
    }

    private sealed class FixedYieldRefresh(Action refresh) : IMoneyMarketYieldRefresh
    {
        public int Calls { get; private set; }
        public Task<FidelityRefreshResult> RefreshAsync(CancellationToken ct)
        {
            Calls++;
            refresh();
            return Task.FromResult(new FidelityRefreshResult(1,[]));
        }
    }

    private sealed class FixedMoneyMarketReader(MoneyMarketSnapshot snapshot) : IMoneyMarketSnapshotReader
    {
        public DateOnly RequestedDate { get; private set; }
        public MoneyMarketSnapshot Snapshot { get; set; } = snapshot;
        public int Calls { get; private set; }
        public Task<IReadOnlyList<MoneyMarketSnapshot>> ReadSnapshotsAsync(DateOnly valuationDate, CancellationToken ct)
        {
            RequestedDate = valuationDate;
            Calls++;
            return Task.FromResult<IReadOnlyList<MoneyMarketSnapshot>>([Snapshot]);
        }
    }

    private static SnapshotTransaction Transaction(
        Guid userId,
        Guid? portfolioId,
        decimal shares,
        decimal price,
        DateOnly date,
        string action = "buy",
        bool settlesToCash = false,
        decimal cashUsed = 0m) =>
        new(
            Guid.NewGuid(),
            userId,
            Guid.Parse("4484e031-9d31-4cd5-83f8-a699f52a803e"),
            "ABC",
            "EUR",
            shares,
            price,
            date,
            portfolioId,
            portfolioId is null ? null : "Main",
            action,
            CashUsed: cashUsed,
            SettlesToCash: settlesToCash);

    private sealed class RecordingStore(
        IReadOnlyList<SnapshotTransaction> transactions,
        IReadOnlyList<SnapshotWithdrawal>? withdrawals = null) : IPortfolioSnapshotStore
    {
        public int ReadCount { get; private set; }
        public IReadOnlyList<PortfolioSnapshotRecord> Upserted { get; private set; } = [];

        public Task<IReadOnlyList<SnapshotTransaction>> ReadTransactionsAsync(
            CancellationToken cancellationToken = default)
        {
            ReadCount++;
            return Task.FromResult(transactions);
        }

        public Task<IReadOnlyList<SnapshotWithdrawal>> ReadWithdrawalsAsync(
            CancellationToken cancellationToken = default) =>
            Task.FromResult(withdrawals ?? (IReadOnlyList<SnapshotWithdrawal>)[]);

        public Task UpsertAsync(
            IReadOnlyList<PortfolioSnapshotRecord> records,
            CancellationToken cancellationToken = default)
        {
            Upserted = records;
            return Task.CompletedTask;
        }
    }

    private sealed class FixedQuoteService(QuoteLookupResult result) : IQuoteService
    {
        public Task<QuoteLookupResult> GetAsync(
            IReadOnlyList<string> symbols,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(result);
    }

    private sealed class FixedFxRateService(JsonElement payload) : IFxRateService
    {
        public Task<JsonElement> GetAsync(
            string baseCurrency,
            CancellationToken cancellationToken = default) =>
            Task.FromResult(payload);
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
