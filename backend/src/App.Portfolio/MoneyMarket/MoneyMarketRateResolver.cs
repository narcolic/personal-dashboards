namespace PortfolioTerminal.Portfolio.MoneyMarket;

/// <summary>Resolves each day's plan and fee independently of the fund observation date.</summary>
public sealed class MoneyMarketRateResolver
{
    private readonly MoneyMarketYield[] _yields;
    private readonly MoneyMarketPlanChange[] _plans;
    private readonly MoneyMarketFee[] _fees;
    private readonly MoneyMarketManualRate[] _manual;

    public MoneyMarketRateResolver(IEnumerable<MoneyMarketYield> yields,
        IEnumerable<MoneyMarketPlanChange> plans, IEnumerable<MoneyMarketFee> fees,
        IEnumerable<MoneyMarketManualRate>? manual = null)
    {
        _yields = [.. yields.OrderByDescending(x => x.Date)];
        _plans = [.. plans.OrderByDescending(x => x.Date)];
        _fees = [.. fees.OrderByDescending(x => x.Date)];
        _manual = [.. (manual ?? []).OrderByDescending(x => x.Date)];
        if (_yields.Select(x => x.Date).Distinct().Count() != _yields.Length ||
            _plans.Select(x => x.Date).Distinct().Count() != _plans.Length ||
            _fees.Select(x => (x.Date, x.Plan)).Distinct().Count() != _fees.Length ||
            _manual.Select(x => (x.Date, x.Plan)).Distinct().Count() != _manual.Length)
            throw new ArgumentException("Duplicate effective dates in money market rate history.");
    }

    public MoneyMarketDailyRate? Resolve(DateOnly date)
    {
        var plan = _plans.FirstOrDefault(x => x.Date <= date);
        if (plan is null) return null;
        var yield = _yields.FirstOrDefault(x => x.Date <= date);
        var fee = _fees.FirstOrDefault(x => x.Date <= date && x.Plan == plan.Plan);
        var manual = _manual.FirstOrDefault(x => x.Date <= date && x.Date >= plan.Date && x.Plan == plan.Plan);
        // Prefer a same-day or newer user-supplied net APY over stale observations; never subtract fees twice.
        if (manual is not null && (yield is null || fee is null || manual.Date >= yield.Date))
            return new(manual.AnnualNetRate / 365m, manual.Date, true);
        if (yield is null || fee is null) return null;
        return new(yield.DailyFactor - fee.AnnualRate / 365m, yield.Date,
            yield.Estimated || yield.Date != date);
    }
}
