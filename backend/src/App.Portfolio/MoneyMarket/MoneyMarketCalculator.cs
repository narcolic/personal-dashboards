namespace PortfolioTerminal.Portfolio.MoneyMarket;

/// <summary>Pure end-of-day valuation. Does not persist or increment existing earnings.</summary>
public static class MoneyMarketCalculator
{
    public static MoneyMarketValuation Calculate(MoneyMarketOpening opening,
        IEnumerable<MoneyMarketEvent> events, DateOnly asOf,
        Func<DateOnly, MoneyMarketDailyRate?> resolveRate, Func<DateOnly, bool> isBusinessDay)
    {
        ArgumentNullException.ThrowIfNull(resolveRate);
        ArgumentNullException.ThrowIfNull(isBusinessDay);
        if (opening.Date > asOf || opening.Balance < 0 || opening.PendingEarnings < 0 ||
            opening.PendingEarnings > opening.Balance)
            throw new ArgumentException("Invalid opening balance or valuation date.", nameof(opening));
        var ordered = events.OrderBy(x => x.Date).ThenBy(x => x.Sequence).ToArray();
        if (ordered.Any(x => x.Date <= opening.Date) ||
            ordered.Select(x => x.Id).Distinct().Count() != ordered.Length ||
            ordered.Select(x => (x.Date, x.Sequence)).Distinct().Count() != ordered.Length)
            throw new ArgumentException("Events must be unique and after the opening checkpoint.", nameof(events));
        var dailyEvents = ordered.Where(x => x.Date <= asOf).ToLookup(x => x.Date);
        decimal net = opening.NetContributions;
        decimal pending = opening.PendingEarnings ?? 0m;
        decimal priorPending = 0m;
        decimal invested = opening.Balance - pending;
        decimal confirmed = opening.Balance - net;
        var estimatedSplit = opening.PendingEarnings is null;
        var confirmedDate = opening.Date;
        var carried = 0;
        var estimatedRateDays = 0;
        var missing = 0;
        var monthOpeningEarnings = confirmed;
        var monthOpeningIncomplete = false;
        var reconciliations = new List<MoneyMarketReconciliation>();

        for (var date = opening.Date; date < asOf;)
        {
            date = date.AddDays(1);
            if (date.Day == 1)
            {
                monthOpeningEarnings = invested + pending + priorPending - net;
                monthOpeningIncomplete = missing > 0;
                priorPending += pending;
                pending = 0m;
            }
            // Reinvest only completed months; current-month accrual is never compounded daily.
            if (priorPending > 0 && isBusinessDay(date))
            {
                invested += priorPending;
                priorPending = 0m;
            }
            if (invested > 0)
            {
                var rate = resolveRate(date);
                if (rate is null) missing++;
                else
                {
                    if (rate.SourceDate > date || rate.Factor is < -1m or > 1m)
                        throw new InvalidOperationException("Invalid daily money market rate.");
                    if (rate.SourceDate != date) carried++;
                    if (rate.Estimated || rate.SourceDate != date) estimatedRateDays++;
                    var earnings = decimal.Round(invested * rate.Factor, 12, MidpointRounding.ToEven);
                    if (earnings >= 0) pending += earnings;
                    else
                    {
                        // A negative return consumes accrued income before invested balance.
                        var reduction = Math.Min(-earnings, pending);
                        pending -= reduction;
                        earnings += reduction;
                        reduction = Math.Min(-earnings, priorPending);
                        priorPending -= reduction;
                        invested += earnings + reduction;
                    }
                }
            }
            foreach (var item in dailyEvents[date])
            {
                if (item.Amount < 0 || item.PendingEarnings < 0)
                    throw new InvalidOperationException("Invalid money market event amount.");
                switch (item.Kind)
                {
                    case MoneyMarketEventKind.Deposit:
                        if (item.Amount == 0 || item.PendingEarnings is not null) throw new InvalidOperationException("Invalid deposit.");
                        net += item.Amount;
                        invested += item.Amount;
                        break;
                    case MoneyMarketEventKind.Withdrawal:
                        if (item.Amount == 0 || item.Amount > invested + pending + priorPending)
                            throw new InvalidOperationException("Withdrawal exceeds available balance or is zero.");
                        // By default redeem invested shares first; optional explicit pending component.
                        var fromPending = item.PendingEarnings ?? Math.Max(0m, item.Amount - invested);
                        if (fromPending > item.Amount || fromPending > pending + priorPending || item.Amount - fromPending > invested)
                            throw new InvalidOperationException("Invalid withdrawal split.");
                        var fromPrior = Math.Min(priorPending, fromPending);
                        priorPending -= fromPrior;
                        pending -= fromPending - fromPrior;
                        invested -= item.Amount - fromPending;
                        net -= item.Amount;
                        break;
                    case MoneyMarketEventKind.Reconcile:
                        var before = invested + pending + priorPending;
                        var adjustment = item.Amount - before;
                        var correctedPending = item.PendingEarnings ?? Math.Clamp(pending + priorPending + adjustment, 0m, item.Amount);
                        if (correctedPending > item.Amount) throw new InvalidOperationException("Pending earnings exceed actual balance.");
                        estimatedSplit = item.PendingEarnings is null || (priorPending > 0 && correctedPending != pending + priorPending);
                        priorPending = Math.Min(priorPending, correctedPending);
                        pending = correctedPending - priorPending;
                        invested = item.Amount - correctedPending;
                        confirmed = item.Amount - net;
                        confirmedDate = date;
                        carried = 0;
                        estimatedRateDays = 0;
                        missing = 0;
                        reconciliations.Add(new(item.Id, date, before, item.Amount, adjustment));
                        break;
                    default: throw new InvalidOperationException("Unknown money market event.");
                }
            }
        }
        var totalEarnings = invested + pending + priorPending - net;
        return new(asOf, net, invested, pending + priorPending, confirmed,
            totalEarnings - confirmed, confirmedDate,
            estimatedSplit, carried, estimatedRateDays, missing, reconciliations.AsReadOnly())
        {
            // Money movements cancel out of lifetime earnings, including withdrawals of accrued income.
            MonthlyEarnings = monthOpeningIncomplete || missing > 0 ? null : totalEarnings - monthOpeningEarnings
        };
    }
}
