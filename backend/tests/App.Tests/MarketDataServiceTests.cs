using System.Net;
using System.Text;
using PortfolioTerminal.Portfolio.MarketData;

namespace PortfolioTerminal.Tests;

public sealed class MarketDataServiceTests
{
    [Theory]
    [InlineData(1796836523L, 13268, 12986)]
    [InlineData(1796740200L, 12986, 13087)]
    [InlineData(1796308200L, 15057, 15057)]
    public async Task YahooQuoteServiceUsesCloseBeforeQuotedSession(
        long marketTime,
        int priceInCents,
        int previousCloseInCents)
    {
        using var client = Client(_ => JsonResponse(FormattableString.Invariant($$"""
            {
              "chart": {
                "result": [{
                  "meta": {
                    "currency": "USD",
                    "symbol": "NVDA",
                    "exchangeName": "NMS",
                    "fullExchangeName": "NasdaqGS",
                    "instrumentType": "EQUITY",
                    "regularMarketPrice": {{priceInCents / 100m}},
                    "regularMarketTime": {{marketTime}},
                    "exchangeTimezoneName": "America/New_York",
                    "chartPreviousClose": 151.72,
                    "longName": "NVIDIA Corporation",
                    "shortName": "NVIDIA Corporation"
                  },
                  "timestamp": [1796308200, 1796394600, 1796653800, 1796740200, 1796826600],
                  "indicators": {
                    "quote": [{"close": [150.57, 138.81, 130.87, 129.86, 132.24]}]
                  }
                }],
                "error": null
              }
            }
            """)), new Uri("https://query1.finance.yahoo.com/"));
        var service = new YahooQuoteService(client);

        var result = await service.GetAsync(["NVDA"]);

        var quote = Assert.Single(result.Quotes);
        Assert.Empty(result.Failed);
        Assert.Equal("NVDA", quote.Symbol);
        Assert.Equal(priceInCents / 100m, quote.RegularMarketPrice);
        Assert.Equal(previousCloseInCents / 100m, quote.RegularMarketPreviousClose);
        Assert.Equal("NasdaqGS", quote.FullExchangeName);
        Assert.Equal("EQUITY", quote.QuoteType);
        Assert.Equal(marketTime, quote.RegularMarketTime);
    }

    [Fact]
    public async Task FxRateServiceUsesFallbackProviderWhenPrimaryFails()
    {
        using var client = Client(request =>
            request.RequestUri?.Host == "api.frankfurter.app"
                ? new HttpResponseMessage(HttpStatusCode.ServiceUnavailable)
                : JsonResponse("""{"rates":{"USD":1,"EUR":0.86}}"""));
        var service = new FxRateService(client);

        var result = await service.GetAsync("USD");

        Assert.Equal(0.86m, result.GetProperty("rates").GetProperty("EUR").GetDecimal());
    }

    [Fact]
    public async Task MarketStatusServiceMergesHoursAndStatusPayloads()
    {
        using var client = Client(request =>
            request.RequestUri?.AbsolutePath.EndsWith("/hours", StringComparison.Ordinal) == true
                ? JsonResponse("""
                    {"data":{"markets":[{
                      "id":"nasdaq",
                      "exchange":"NASDAQ",
                      "timezone":"America/New_York",
                      "tradingHours":{"regular":{"start":"09:30","end":"16:00"}}
                    }]}}
                    """)
                : JsonResponse("""
                    {"markets":[{
                      "id":"nasdaq",
                      "status":{"isOpen":true,"status":"open"}
                    }]}
                    """));
        var now = new DateTimeOffset(2026, 8, 11, 12, 0, 0, TimeSpan.Zero);
        var service = new MarketStatusService(client, new FixedTimeProvider(now));

        var result = await service.GetAsync(["nasdaq"]);

        var market = Assert.Single(result.Markets);
        Assert.Equal(now, result.FetchedAt);
        Assert.Equal("nasdaq", market.Id);
        Assert.Equal("NASDAQ", market.Exchange);
        Assert.True(market.TradingHours?.GetProperty("regular").GetProperty("start").GetString() == "09:30");
        Assert.True(market.Status?.GetProperty("isOpen").GetBoolean());
    }

    private static HttpClient Client(
        Func<HttpRequestMessage, HttpResponseMessage> responder,
        Uri? baseAddress = null) =>
        new(new StubHandler(responder)) { BaseAddress = baseAddress };

    private static HttpResponseMessage JsonResponse(string json) =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };

    private sealed class StubHandler(
        Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken) =>
            Task.FromResult(responder(request));
    }

    private sealed class FixedTimeProvider(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
