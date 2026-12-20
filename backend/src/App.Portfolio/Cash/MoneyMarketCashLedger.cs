using Npgsql;

namespace PortfolioTerminal.Portfolio.Cash;

// The migration is optional during rolling upgrades. Check in the same transaction
// instead of swallowing undefined-table errors (which invalidate the transaction).
internal static class MoneyMarketCashLedger
{
    public static async Task<bool> IsAvailableAsync(NpgsqlConnection connection,
        NpgsqlTransaction transaction, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand(
            "select to_regclass('public.money_market_position_events') is not null", connection, transaction);
        return (bool)(await command.ExecuteScalarAsync(ct).ConfigureAwait(false))!;
    }

    private const string Join = """
        from public.money_market_position_events e
        join public.money_market_positions p on p.id=e.position_id and p.user_id=e.user_id
        join public.money_market_funds f on f.isin=p.isin
        where e.user_id=$1 and e.kind in ('deposit','withdrawal')
        """;
    private const string Cash = "case when e.kind='deposit' then -e.cash_amount else e.cash_amount end";
    private const string External = "case when e.kind='deposit' then e.amount-e.cash_amount else -(e.amount-e.cash_amount) end";

    public static string BalanceUnion => $"""
        union all
        select p.portfolio_id, f.currency, {Cash},
               case when e.event_date=$2 then {External} else 0 end, 0::numeric
        {Join} and e.event_date <= $2
        union all
        select p.portfolio_id,f.currency,0::numeric,p.opening_balance,0::numeric
        from public.money_market_positions p join public.money_market_funds f on f.isin=p.isin
        where p.user_id=$1 and p.opening_date=$2
        """;

    public static string AvailableUnion => $"""
        union all
        select {Cash}
        {Join} and p.portfolio_id is not distinct from $2 and f.currency=$3 and e.event_date <= $4
        """;

    public static string DailyUnion => $"""
        union all
        select p.portfolio_id,f.currency,e.event_date,{Cash}
        {Join}
        """;
}
