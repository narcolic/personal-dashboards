[CmdletBinding()]
param([switch]$CheckLiveFidelity)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$container = "portfolio-mmf-qa-$([Guid]::NewGuid().ToString('N').Substring(0,12))"
$password = [Guid]::NewGuid().ToString('N')
$created = $false
$oldMmf = $env:MONEY_MARKET_TEST_DATABASE
$oldActivity = $env:ACTIVITY_TEST_DATABASE
$oldLive = $env:MONEY_MARKET_TEST_LIVE_FIDELITY
try {
    & docker info --format '{{.ServerVersion}}' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Start Docker Desktop and run this script again from your own PowerShell.' }
    # Use an isolated, randomly named container and an ephemeral loopback port.
    # No production database, connection string, volumes or credentials are used.
    & docker run --rm --detach --name $container --publish '127.0.0.1::5432' --env "POSTGRES_PASSWORD=$password" postgres:16-alpine | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not start disposable PostgreSQL.' }
    $created = $true
    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        & docker exec $container pg_isready -h 127.0.0.1 -U postgres 2>$null | Out-Null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'Disposable PostgreSQL did not become ready.' }
    # Inspect the structured published-port data rather than parsing the human-readable
    # `docker port` output (which may vary between Docker Desktop / PowerShell versions).
    $portsJson = & docker inspect --format '{{json .NetworkSettings.Ports}}' $container
    if ($LASTEXITCODE -ne 0) { throw 'Docker inspect failed while reading the disposable database port.' }
    $ports = ($portsJson -join "`n") | ConvertFrom-Json
    $bindings = @($ports.'5432/tcp' | Where-Object { $null -ne $_ })
    if ($bindings.Count -eq 0 -or @($bindings | Where-Object { $_.HostIp -notin @('127.0.0.1', '::1') }).Count -gt 0) {
        throw "Expected a loopback-only PostgreSQL port binding. Docker reported: $($portsJson -join ' ')"
    }
    $binding = $bindings | Where-Object { $_.HostIp -eq '127.0.0.1' } | Select-Object -First 1
    $port = 0
    if ($null -eq $binding -or -not [int]::TryParse([string]$binding.HostPort, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
        throw "Could not determine the IPv4 loopback database port. Docker reported: $($portsJson -join ' ')"
    }
    Write-Host "Disposable PostgreSQL listening on 127.0.0.1:$port" -ForegroundColor Cyan
    $connection = "Host=127.0.0.1;Port=$port;Database=postgres;Username=postgres;Password=$password;Pooling=false"
    $env:MONEY_MARKET_TEST_DATABASE = $connection
    $env:ACTIVITY_TEST_DATABASE = $connection
    $env:MONEY_MARKET_TEST_LIVE_FIDELITY = if ($CheckLiveFidelity) { 'true' } else { 'false' }
    Write-Host 'Running Money Market and activity integration tests against disposable PostgreSQL...' -ForegroundColor Cyan
    & dotnet test (Join-Path $root 'backend\tests\App.Tests\App.Tests.csproj') --filter 'FullyQualifiedName~MoneyMarket|FullyQualifiedName~ActivityDatabaseTests|FullyQualifiedName~FidelityYieldWorkbookTests|FullyQualifiedName~PortfolioSnapshotJobTests' -m:1
    if ($LASTEXITCODE -ne 0) { throw 'Integration tests did not pass. Share the test output with the developer.' }
} finally {
    $env:MONEY_MARKET_TEST_DATABASE = $oldMmf
    $env:ACTIVITY_TEST_DATABASE = $oldActivity
    $env:MONEY_MARKET_TEST_LIVE_FIDELITY = $oldLive
    if ($created) {
        # Only the unique container created by this invocation is removed; --rm handles its storage.
        & docker stop $container | Out-Null
    }
}
