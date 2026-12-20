using Npgsql;
using PortfolioTerminal.Data;

namespace PortfolioTerminal.Portfolio.MoneyMarket;

public sealed record FidelityRefreshResult(int Observations, IReadOnlyList<string> Warnings);

public sealed class FidelityRefreshCache : IDisposable
{
    internal SemaphoreSlim Gate { get; } = new(1,1);
    internal FidelityRefreshResult? Result { get; set; }
    internal DateTimeOffset ExpiresAt { get; set; }
    public void Dispose() => Gate.Dispose();
}

public interface IMoneyMarketYieldRefresh
{
    Task<FidelityRefreshResult> RefreshAsync(CancellationToken ct);
}

public sealed class FidelityYieldProvider(HttpClient http, AppDataSource dataSource, TimeProvider timeProvider, FidelityRefreshCache cache) : IMoneyMarketYieldRefresh
{
    private static readonly (string Url, HashSet<string> Isins)[] Files =
    [
        ("https://www.fidelity.ie/media/Ireland/Excel/lvnav-eur-daily-price.xlsx", ["IE000AZVL3K0", "IE0002RUHW32"]),
        ("https://www.fidelity.ie/media/Ireland/Excel/lvnav-usd-daily-price.xlsx", ["IE000H9J0QX4"]),
    ];

    public Task<FidelityRefreshResult> RefreshAsync(CancellationToken ct) => RefreshAsync(false, ct);

    public async Task<FidelityRefreshResult> RefreshAsync(bool retryFailed, CancellationToken ct)
    {
        var previousResult = cache.Result;
        await cache.Gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (cache.Result is { } cached && cache.ExpiresAt > timeProvider.GetUtcNow() &&
                (!retryFailed || cached.Warnings.Count == 0 || !ReferenceEquals(previousResult, cached))) return cached;
            var result = await RefreshCoreAsync(ct).ConfigureAwait(false);
            cache.Result = result;
            cache.ExpiresAt = timeProvider.GetUtcNow().Add(result.Warnings.Count == 0 ? TimeSpan.FromMinutes(5) : TimeSpan.FromSeconds(30));
            return result;
        }
        finally { cache.Gate.Release(); }
    }

    private async Task<FidelityRefreshResult> RefreshCoreAsync(CancellationToken ct)
    {
        int count = 0;
        var warnings = new List<string>();
        foreach (var file in Files)
        {
            IReadOnlyList<FidelityYieldObservation> observations;
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeout.CancelAfter(TimeSpan.FromSeconds(15));
                using var response = await http.GetAsync(new Uri(file.Url), HttpCompletionOption.ResponseHeadersRead, timeout.Token).ConfigureAwait(false);
                response.EnsureSuccessStatusCode();
                await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token).ConfigureAwait(false);
                using var buffer = new MemoryStream();
                var bytes = new byte[8192];
                int read;
                while ((read = await stream.ReadAsync(bytes, timeout.Token).ConfigureAwait(false)) > 0)
                {
                    if (buffer.Length + read > 5_000_000) throw new InvalidDataException("Workbook exceeds size limit.");
                    buffer.Write(bytes, 0, read);
                }
                buffer.Position = 0;
                observations = FidelityYieldWorkbook.Read(buffer, file.Isins, file.Url);
                var today = DateOnly.FromDateTime(timeProvider.GetUtcNow().UtcDateTime);
                if (observations.Any(x => x.Date > today || x.Date.Year < 2023)) throw new InvalidDataException("Unexpected valuation date.");
            }
            catch (Exception ex) when (ex is HttpRequestException or IOException or InvalidDataException or System.Xml.XmlException or FormatException or ArgumentException or IndexOutOfRangeException or OverflowException or KeyNotFoundException || ex is OperationCanceledException && !ct.IsCancellationRequested)
            {
                var reason = ex switch
                {
                    HttpRequestException httpError when httpError.StatusCode.HasValue => $"HTTP {(int)httpError.StatusCode.Value}",
                    HttpRequestException => "network request failed",
                    OperationCanceledException => "request timed out",
                    InvalidDataException => ex.Message.Length <= 160 ? ex.Message : ex.Message[..160],
                    _ => $"invalid workbook ({ex.GetType().Name})"
                };
                warnings.Add($"Fidelity {string.Join(", ", file.Isins)} unavailable ({reason}); existing yield history retained.");
                continue;
            }
            count += await dataSource.ExecuteAsSystemAsync(async (connection, tx, token) =>
            {
                foreach (var row in observations)
                {
                    await using var cmd = new NpgsqlCommand("""
                        insert into public.money_market_fund_yields (isin,valuation_date,daily_factor,published_annual_yield,source,estimated)
                        values ($1,$2,$3,$4,$5,$6)
                        on conflict (isin,valuation_date) do update set daily_factor=excluded.daily_factor,
                          published_annual_yield=excluded.published_annual_yield,source=excluded.source,estimated=excluded.estimated,retrieved_at=now()
                        """, connection, tx);
                    cmd.Parameters.AddWithValue(row.Isin); cmd.Parameters.AddWithValue(row.Date); cmd.Parameters.AddWithValue(row.DailyFactor);
                    cmd.Parameters.AddWithValue(row.AnnualYield); cmd.Parameters.AddWithValue(row.Source); cmd.Parameters.AddWithValue(row.Estimated);
                    await cmd.ExecuteNonQueryAsync(token).ConfigureAwait(false);
                }
                return observations.Count;
            }, ct).ConfigureAwait(false);
        }
        return new(count, warnings);
    }
}
