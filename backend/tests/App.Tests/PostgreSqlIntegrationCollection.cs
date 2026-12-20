namespace PortfolioTerminal.Tests;

// Databases are isolated, but PostgreSQL roles are shared across the server.
// Serialize database fixtures so concurrent role creation cannot race.
[CollectionDefinition("PostgreSQL integration tests")]
public sealed class PostgreSqlIntegrationDefinition;
