namespace PortfolioTerminal.Portfolio.MoneyMarket;

public enum MoneyMarketPlan { Standard, Plus, Premium, Metal, Ultra }
public enum MoneyMarketEventKind { Deposit, Withdrawal, Reconcile }

// Dates are effective end-of-day settlement dates, not order submission dates.
public sealed record MoneyMarketOpening(DateOnly Date, decimal NetContributions,
    decimal Balance, decimal? PendingEarnings);

public sealed record MoneyMarketEvent(Guid Id, DateOnly Date, long Sequence,
    MoneyMarketEventKind Kind, decimal Amount, decimal? PendingEarnings = null);

// Rates are fractions (0.04 = 4% annual, 0.0001 = 0.01% daily).
// Provider adapters must normalize multi-day distributions before creating observations.
public sealed record MoneyMarketYield(DateOnly Date, decimal DailyFactor, bool Estimated = false);
public sealed record MoneyMarketPlanChange(DateOnly Date, MoneyMarketPlan Plan);
public sealed record MoneyMarketFee(DateOnly Date, MoneyMarketPlan Plan, decimal AnnualRate);
public sealed record MoneyMarketManualRate(DateOnly Date, MoneyMarketPlan Plan, decimal AnnualNetRate);
public sealed record MoneyMarketDailyRate(decimal Factor, DateOnly SourceDate, bool Estimated);

public sealed record MoneyMarketReconciliation(Guid EventId, DateOnly Date, decimal PreviousBalance,
    decimal ActualBalance, decimal Adjustment);

public sealed record MoneyMarketValuation(DateOnly AsOf, decimal NetContributions,
    decimal InvestedBalance, decimal PendingEarnings, decimal ConfirmedEarnings,
    decimal AccruedSinceConfirmation, DateOnly LastConfirmation, bool EstimatedSplit,
    int CarriedForwardDays, int EstimatedRateDays, int MissingRateDays, IReadOnlyList<MoneyMarketReconciliation> Reconciliations)
{
    public decimal Balance => InvestedBalance + PendingEarnings;
    public decimal TotalEarnings => Balance - NetContributions;
    public bool IsIncomplete => MissingRateDays > 0;
    public decimal? MonthlyEarnings { get; init; }
}
