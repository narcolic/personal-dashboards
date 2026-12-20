using Npgsql;
using PortfolioTerminal.Api.Auth;
using PortfolioTerminal.Portfolio.MoneyMarket;

namespace PortfolioTerminal.Api.Endpoints;

public static class MoneyMarketEndpoints
{
    public static IEndpointRouteBuilder MapMoneyMarketEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var group = endpoints.MapGroup("/api/portfolio/money-market").WithTags("Money Market Funds").RequireAuthorization();
        group.MapGet("", (MoneyMarketStore store, ICurrentUser user, CancellationToken ct) => store.ListAsync(user.UserId, ct));
        group.MapPost("", (MoneyMarketCreate input, MoneyMarketStore store, ICurrentUser user, CancellationToken ct) =>
            Run(async () => Results.Ok(new { id = await store.CreateAsync(user.UserId,input,ct) })));
        group.MapPost("/{id:guid}/events", (Guid id,MoneyMarketMutation input,MoneyMarketStore store,ICurrentUser user,CancellationToken ct) =>
            Run(async () => Results.Ok(await store.AddEventAsync(user.UserId,id,input,ct))));
        group.MapPost("/{id:guid}/plan", (Guid id,MoneyMarketPlanInput input,MoneyMarketStore store,ICurrentUser user,CancellationToken ct) =>
            Run(async () => Results.Ok(await store.ChangePlanAsync(user.UserId,id,input,ct))));
        group.MapPost("/{id:guid}/rate", (Guid id,MoneyMarketRateInput input,MoneyMarketStore store,ICurrentUser user,CancellationToken ct) =>
            Run(async () => Results.Ok(await store.SetRateAsync(user.UserId,id,input,ct))));
        group.MapPost("/{id:guid}/label", (Guid id, MoneyMarketAccountLabelInput input, MoneyMarketStore store, ICurrentUser user, CancellationToken ct) =>
            Run(async () => Results.Ok(new { accountLabel = await store.RenameAsync(user.UserId, id, input, ct) })));
        group.MapPost("/quotes", (DateOnly date, bool? retryFailed, FidelityYieldProvider provider, MoneyMarketStore store, ICurrentUser user, CancellationToken ct) =>
            Run(async () =>
            {
                var refresh = await provider.RefreshAsync(retryFailed == true, ct);
                var quotes = await store.QuoteAsync(user.UserId, date, ct);
                return Results.Ok(new { quotes, warnings = refresh.Warnings });
            }));
        group.MapPost("/revalue", (FidelityYieldProvider provider, CancellationToken ct) => provider.RefreshAsync(true, ct));
        return endpoints;
    }

    private static async Task<IResult> Run(Func<Task<IResult>> work)
    {
        try { return await work().ConfigureAwait(false); }
        catch (KeyNotFoundException) { return Results.NotFound(); }
        catch (ArgumentException ex) { return Results.Problem(statusCode:400,detail:ex.Message); }
        catch (InvalidOperationException ex) { return Results.Problem(statusCode:409,detail:ex.Message); }
        catch (PostgresException ex) when (ex.SqlState is PostgresErrorCodes.UniqueViolation or PostgresErrorCodes.CheckViolation)
        { return Results.Problem(statusCode:409,detail:"The entry conflicts with existing history or is invalid."); }
    }
}
