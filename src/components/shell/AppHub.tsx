import { DashboardIcon } from "@/components/shell/DashboardIcon";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { TerminalCard } from "@/components/terminal/TerminalCard";
import { dashboards } from "@/components/shell/dashboards";
import { useQuotes } from "@/routes/_authenticated/portfolio/hooks/useQuotes";
import { fmtCurrency } from "@/lib/portfolio/formatters";
import { portfolioFxQueryOptions, portfolioHoldingsQueryOptions } from "@/lib/portfolio/queries";
import { listFunds, moneyMarketKey } from "@/lib/portfolio/moneyMarket/api";
import { usePortfolioCash } from "@/routes/_authenticated/portfolio/hooks/usePortfolioCash";
import { totalMarketValue } from "@/lib/portfolio/holdings/value";
import { convertContribution } from "@/lib/portfolio/contributions/calculations";
import { useHomeCurrency } from "@/lib/profile";
import type { HoldingRow } from "@/lib/portfolio/types";
import { useCarServiceAnalytics } from "@/routes/_authenticated/car-service/hooks/useCarServiceAnalytics";
import { formatDate as formatCarDate } from "@/routes/_authenticated/car-service/utils/carServiceUtils";
import { useTranslation } from "react-i18next";
import { BottomStatusBar } from "@/components/shell/BottomStatusBar";
import { BrandLockup } from "@/components/brand/BrandLockup";
import { useTracker, money } from "@/lib/subscriptions";

const EMPTY_HOLDINGS: HoldingRow[] = [];

export function AppHub() {
  const { t } = useTranslation();

  return (
    <div className="min-h-screen bg-background text-foreground grid-bg px-4 py-8 pb-14">
      <div className="mx-auto max-w-5xl">
        <div className="mb-8 flex items-end justify-between gap-4">
          <div>
            <BrandLockup />
            <h1 className="mt-6 text-2xl font-bold uppercase tracking-[0.2em]">
              {t("shell.dashboards")}
            </h1>
          </div>
        </div>

        <div className="grid auto-rows-[minmax(12rem,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {dashboards.map((dashboard) =>
            dashboard.path ? (
              <Link
                key={dashboard.titleKey}
                to={dashboard.path}
                className="group block rounded-[10px] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary"
              >
                <TerminalCard
                  bodyClassName="p-4 flex h-full flex-col"
                  className="h-full transition-colors duration-200 group-hover:border-primary"
                >
                  <div className="flex items-center gap-3 text-primary">
                    <DashboardIcon titleKey={dashboard.titleKey} />
                    <h2 className="text-lg font-bold leading-snug">{t(dashboard.titleKey)}</h2>
                  </div>
                  <div className="flex-1">
                    {dashboard.titleKey === "dashboards.portfolioTitle" ? (
                      <PortfolioHubSummary />
                    ) : null}
                    {dashboard.titleKey === "dashboards.carServiceTitle" ? (
                      <CarServiceHubSummary />
                    ) : null}
                    {dashboard.titleKey === "dashboards.subscriptionsTitle" ? (
                      <SubscriptionHubSummary />
                    ) : null}
                  </div>
                  <div className="mt-3 border-t border-border/70 pt-2 text-[10px] uppercase tracking-[0.25em] text-foreground">
                    {t("shell.open")}
                  </div>
                </TerminalCard>
              </Link>
            ) : (
              <TerminalCard
                key={dashboard.titleKey}
                bodyClassName="p-4 flex h-full flex-col"
                className="h-full border-border/40 bg-card/50 opacity-75"
              >
                <div className="flex flex-1 items-center gap-3 text-primary/65">
                  <DashboardIcon titleKey={dashboard.titleKey} />
                  <h2 className="text-lg font-bold leading-snug">{t(dashboard.titleKey)}</h2>
                </div>
                <div className="mt-3 border-t border-border/50 pt-2">
                  <div className="inline-flex cursor-not-allowed items-center border border-border/50 bg-background/40 px-2 py-1 text-[9px] uppercase tracking-[0.22em] text-muted-foreground/80">
                    {t("shell.comingSoon")}
                  </div>
                </div>
              </TerminalCard>
            ),
          )}
        </div>
      </div>
      <BottomStatusBar />
    </div>
  );
}

function SubscriptionHubSummary() {
  const { t } = useTranslation();
  const tracker = useTracker();
  if (tracker.isPending || tracker.isError || !tracker.data) return null;
  return (
    <div className="mt-4 text-xl font-bold text-foreground">
      {money(tracker.data.summary.myMonthly, tracker.data.state.homeCurrency)}
      <span className="ml-2 text-[10px] font-normal uppercase text-muted-foreground">
        / {t("subscriptions.month")} · {t("subscriptions.myShare")}
      </span>
    </div>
  );
}

function PortfolioHubSummary() {
  const { t } = useTranslation();
  const homeCurrencyQ = useHomeCurrency();
  const fxQ = useQuery(portfolioFxQueryOptions());
  const currency = homeCurrencyQ.data?.homeCurrency;
  const holdingsQ = useQuery(portfolioHoldingsQueryOptions());
  const fundsQ = useQuery({
    queryKey: moneyMarketKey,
    queryFn: ({ signal }) => listFunds(signal),
  });
  const cashQ = usePortfolioCash();
  const { enrichedRows, quotesQ } = useQuotes(holdingsQ.data ?? EMPTY_HOLDINGS, {
    staleTime: 60_000,
    gcTime: 30 * 60_000,
    retry: 1,
  });

  if (
    holdingsQ.isLoading ||
    quotesQ.isLoading ||
    homeCurrencyQ.isPending ||
    fxQ.isPending ||
    fundsQ.isLoading ||
    cashQ.isLoading
  ) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.loading")}
      </div>
    );
  }

  if (
    holdingsQ.isError ||
    quotesQ.isError ||
    homeCurrencyQ.isError ||
    fundsQ.isError ||
    cashQ.isError ||
    !currency
  ) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.noData")}
      </div>
    );
  }

  const fundRows = (fundsQ.data ?? []).map((f) => ({
    marketValue: f.valuation.balance,
    currency: f.currency,
  }));
  const cashRows = (cashQ.data ?? []).map((c) => ({
    marketValue: c.availableAmount,
    currency: c.currency,
  }));
  if (enrichedRows.length === 0 && fundRows.length === 0 && cashRows.length === 0) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.noData")}
      </div>
    );
  }

  const totalValue = totalMarketValue(
    [...enrichedRows, ...fundRows, ...cashRows],
    currency,
    fxQ.isError ? {} : (fxQ.data?.rates ?? {}),
  );

  return (
    <div className="mt-3 space-y-1">
      <div className="h-2" aria-hidden="true" />
      <div className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground/80">value</div>
      <div className="truncate text-xl font-bold leading-tight text-foreground">
        {totalValue === null ? t("common.noData") : fmtCurrency(totalValue, currency)}
        {fundsQ.data?.some((f) => f.valuation.isIncomplete) && (
          <div className="text-xs font-normal text-amber-500">{t("mmf.incomplete")}</div>
        )}
      </div>
    </div>
  );
}

function CarServiceHubSummary() {
  const { t } = useTranslation();
  const homeCurrencyQ = useHomeCurrency();
  const fxQ = useQuery(portfolioFxQueryOptions());
  const currency = homeCurrencyQ.data?.homeCurrency;
  const { analytics, isLoading, error } = useCarServiceAnalytics("all");

  if (isLoading || homeCurrencyQ.isPending || fxQ.isPending) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.loading")}
      </div>
    );
  }

  if (error || homeCurrencyQ.isError || !currency) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.noData")}
      </div>
    );
  }

  if (!analytics || analytics.visitCount === 0) {
    return (
      <div className="mt-3 text-[10px] uppercase tracking-[0.2em] text-muted-foreground/80">
        {t("common.noData")}
      </div>
    );
  }

  const yearlyCost = convertContribution(
    analytics.costThisYear,
    "EUR",
    currency,
    fxQ.isError ? {} : (fxQ.data?.rates ?? {}),
  );

  return (
    <div className="mt-3 space-y-1.5">
      <div className="h-2" aria-hidden="true" />
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] uppercase tracking-[0.17em] text-muted-foreground/80">
          last
        </span>
        <span className="text-sm font-semibold text-foreground">
          {analytics.lastVisitDate ? formatCarDate(analytics.lastVisitDate) : "--"}
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] uppercase tracking-[0.17em] text-muted-foreground/80">
          year
        </span>
        <span className="text-sm font-semibold text-foreground">
          {yearlyCost === null ? t("common.noData") : fmtCurrency(yearlyCost, currency)}
        </span>
      </div>
    </div>
  );
}
