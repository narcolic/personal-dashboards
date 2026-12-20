using PortfolioTerminal.Portfolio.MoneyMarket;

namespace PortfolioTerminal.Tests;

public sealed class MoneyMarketCalculatorTests
{
    private static readonly DateOnly Start = new(2026, 12, 17);
    private static readonly MoneyMarketOpening Opening = new(Start, 10000m, 10000m, 0m);
    private static MoneyMarketDailyRate FixedRate(DateOnly d) => new(0.0001m, d, false);
    private static bool Weekday(DateOnly d) => d.DayOfWeek is not (DayOfWeek.Saturday or DayOfWeek.Sunday);
    private static MoneyMarketEvent Event(int day, MoneyMarketEventKind kind, decimal amount,
        decimal? pending = null, long seq = 1) => new(Guid.NewGuid(), Start.AddDays(day), seq, kind, amount, pending);

    [Fact]
    public void AccruesOnCalendarDaysWithoutDailyCompounding()
    {
        var result = MoneyMarketCalculator.Calculate(Opening, [], Start.AddDays(3), FixedRate, Weekday);
        Assert.Equal(10003m, result.Balance);
        Assert.Equal(3m, result.PendingEarnings);
        Assert.Equal(10000m, result.InvestedBalance);
        Assert.Equal(3m, result.AccruedSinceConfirmation);
        Assert.Equal(3m, result.MonthlyEarnings);
    }

    [Fact]
    public void DepositAccruesNextDayAndWithdrawalReducesNextDayBalance()
    {
        var events = new[] { Event(1, MoneyMarketEventKind.Deposit, 1000m), Event(2, MoneyMarketEventKind.Withdrawal, 2000m) };
        var result = MoneyMarketCalculator.Calculate(Opening, events, Start.AddDays(3), FixedRate, Weekday);
        Assert.Equal(9000m, result.NetContributions);
        Assert.Equal(3m, result.TotalEarnings);
        Assert.Equal(9003m, result.Balance);
    }

    [Fact]
    public void ReinvestsOnlyPreviousMonthsEarningsOnFirstBusinessDay()
    {
        var opening = new MoneyMarketOpening(new DateOnly(2026, 12, 30), 10000m, 10005m, 5m);
        var date = new DateOnly(2027, 1, 4);
        var result = MoneyMarketCalculator.Calculate(opening, [], date, FixedRate,
            d => Weekday(d) && d != new DateOnly(2027, 1, 1));
        Assert.Equal(10006m, result.InvestedBalance);
        Assert.Equal(4.0006m, result.PendingEarnings);
        Assert.Equal(10.0006m, result.TotalEarnings);
        Assert.Equal(4.0006m, result.MonthlyEarnings);
    }

    [Theory]
    [InlineData(10006, 5)]
    [InlineData(9999, -2)]
    public void ReconciliationChangesEarningsNotContributions(int actual, int adjustment)
    {
        var events = new[] { Event(1, MoneyMarketEventKind.Reconcile, actual) };
        var result = MoneyMarketCalculator.Calculate(Opening, events, Start.AddDays(1), FixedRate, Weekday);
        Assert.Equal(10000m, result.NetContributions);
        Assert.Equal(actual, result.Balance);
        Assert.Equal(actual - 10000m, result.ConfirmedEarnings);
        Assert.Equal(actual - 10000m, result.MonthlyEarnings);
        Assert.Equal(adjustment, Assert.Single(result.Reconciliations).Adjustment);
        Assert.True(result.EstimatedSplit);
    }

    [Fact]
    public void MultipleReconciliationsAndRepeatedRevaluationAreDeterministic()
    {
        var events = new[] { Event(1, MoneyMarketEventKind.Reconcile, 10006m, 6m), Event(2, MoneyMarketEventKind.Reconcile, 10008m, 8m) };
        var result = MoneyMarketCalculator.Calculate(Opening, events, Start.AddDays(3), FixedRate, Weekday);
        var again = MoneyMarketCalculator.Calculate(Opening, events.Reverse(), Start.AddDays(3), FixedRate, Weekday);
        Assert.Equal(10009m, result.Balance);
        Assert.Equal(8m, result.ConfirmedEarnings);
        Assert.Equal(1m, result.AccruedSinceConfirmation);
        Assert.Equal(result.Balance, again.Balance);
        Assert.Equal(result.Reconciliations.ToArray(), again.Reconciliations.ToArray());
        Assert.False(result.EstimatedSplit);
    }

    [Fact]
    public void MissingRatesAreNotInventedAndReconciliationClearsUncertaintyInTotal()
    {
        var result = MoneyMarketCalculator.Calculate(Opening, [], Start.AddDays(2), _ => null, Weekday);
        Assert.True(result.IsIncomplete);
        Assert.Null(result.MonthlyEarnings);
        Assert.Equal(2, result.MissingRateDays);
        Assert.Equal(10000m, result.Balance);
        var reconciled = MoneyMarketCalculator.Calculate(Opening, [Event(2, MoneyMarketEventKind.Reconcile, 10004m, 4m)], Start.AddDays(2), _ => null, Weekday);
        Assert.False(reconciled.IsIncomplete);
        Assert.Equal(10004m, reconciled.Balance);
        Assert.Equal(4m, reconciled.MonthlyEarnings);
    }

    [Fact]
    public void FullWithdrawalAfterEarningsRetainsLifetimeEarnings()
    {
        var result = MoneyMarketCalculator.Calculate(Opening, [Event(1, MoneyMarketEventKind.Withdrawal, 10001m)], Start.AddDays(2), FixedRate, Weekday);
        Assert.Equal(0m, result.Balance);
        Assert.Equal(-1m, result.NetContributions);
        Assert.Equal(1m, result.TotalEarnings);
        Assert.Equal(1m, result.MonthlyEarnings);
    }

    [Fact]
    public void ImportedOpeningEarningsRemainInLifetimeTotalButAreNotAttributedToTheCurrentMonth()
    {
        var opening = new MoneyMarketOpening(Start, 9000m, 10000m, 0m);
        var result = MoneyMarketCalculator.Calculate(opening, [], Start.AddDays(2), FixedRate, Weekday);
        Assert.Equal(1002m, result.TotalEarnings);
        Assert.Equal(2m, result.MonthlyEarnings);
    }

    [Fact]
    public void ReconciliationAfterMissingPriorMonthRatesCannotEstablishMonthlyOpeningEarnings()
    {
        var opening = new MoneyMarketOpening(new DateOnly(2026, 12, 30), 10000m, 10000m, 0m);
        var date = new DateOnly(2027, 1, 2);
        var reconciliation = new MoneyMarketEvent(Guid.NewGuid(), date, 1, MoneyMarketEventKind.Reconcile, 10003m);
        var result = MoneyMarketCalculator.Calculate(opening, [reconciliation], date,
            d => d.Month == 12 ? null : FixedRate(d), Weekday);
        Assert.Equal(3m, result.TotalEarnings);
        Assert.False(result.IsIncomplete);
        Assert.Null(result.MonthlyEarnings);
    }

    [Fact]
    public void DuplicateEventsAndOverdrawAreRejected()
    {
        var item = Event(1, MoneyMarketEventKind.Deposit, 100m);
        Assert.Throws<ArgumentException>(() => MoneyMarketCalculator.Calculate(Opening, [item, item], Start.AddDays(2), FixedRate, Weekday));
        Assert.Throws<InvalidOperationException>(() => MoneyMarketCalculator.Calculate(Opening, [Event(1, MoneyMarketEventKind.Withdrawal, 10002m)], Start.AddDays(1), FixedRate, Weekday));
    }

    [Fact]
    public void ResolverAppliesCurrentPlanAndFeeEvenForCarriedForwardGrossYield()
    {
        var resolver = new MoneyMarketRateResolver([new(Start, 0.000119422m)],
            [new(Start, MoneyMarketPlan.Premium), new(Start.AddDays(1), MoneyMarketPlan.Metal)],
            [new(Start, MoneyMarketPlan.Premium, 0.0075m), new(Start, MoneyMarketPlan.Metal, 0.005m), new(Start.AddDays(2), MoneyMarketPlan.Metal, 0.006m)]);
        Assert.Equal(0.000119422m - 0.0075m / 365m, resolver.Resolve(Start)!.Factor);
        Assert.Equal(0.000119422m - 0.005m / 365m, resolver.Resolve(Start.AddDays(1))!.Factor);
        Assert.Equal(0.000119422m - 0.006m / 365m, resolver.Resolve(Start.AddDays(2))!.Factor);
        Assert.True(resolver.Resolve(Start.AddDays(1))!.Estimated);
        Assert.Null(resolver.Resolve(Start.AddDays(-1)));
    }

    [Fact]
    public void ManualNetRateDoesNotDeductFeeAgainOrCarryAcrossPlanSwitch()
    {
        var resolver = new MoneyMarketRateResolver([], [new(Start, MoneyMarketPlan.Premium), new(Start.AddDays(2), MoneyMarketPlan.Metal)],
            [new(Start, MoneyMarketPlan.Premium, 0.0075m)], [new(Start, MoneyMarketPlan.Premium, 0.0365m)]);
        Assert.Equal(0.0001m, resolver.Resolve(Start.AddDays(1))!.Factor);
        Assert.Null(resolver.Resolve(Start.AddDays(2)));
    }
    [Fact]
    public void SameDayManualNetRateOverridesObservationUntilNewerYieldArrives()
    {
        var resolver = new MoneyMarketRateResolver([new(Start, 0.00012m), new(Start.AddDays(1), 0.00013m)],
            [new(Start, MoneyMarketPlan.Premium)], [new(Start, MoneyMarketPlan.Premium, 0.0075m)],
            [new(Start, MoneyMarketPlan.Premium, 0.0365m)]);
        Assert.Equal(0.0001m, resolver.Resolve(Start)!.Factor);
        Assert.Equal(0.00013m - 0.0075m / 365m, resolver.Resolve(Start.AddDays(1))!.Factor);
    }
}
