import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { fmt, fmtCurrency, fmtPct } from "@/lib/portfolio/formatters";
import { isPreviousQuoteSession } from "@/lib/portfolio/holdings/dailyChange";
import type { Quote } from "@/lib/portfolio/types";

type HoldingOverviewProps = {
  currency: string;
  quantityHeld: number;
  marketValue: number;
  allocationPct: number;
  dailyChange: number;
  dailyChangePct: number;
  averagePrice: number;
  costBasis: number;
  unrealized: number;
  unrealizedPct: number;
  quote?: Quote;
};

export function HoldingOverview({
  currency,
  quantityHeld,
  marketValue,
  allocationPct,
  dailyChange,
  dailyChangePct,
  averagePrice,
  costBasis,
  unrealized,
  unrealizedPct,
  quote,
}: HoldingOverviewProps) {
  const { t, i18n } = useTranslation();
  const quoteDate = quote?.regularMarketTime ? new Date(quote.regularMarketTime * 1000) : null;
  const quoteTime =
    quoteDate && Number.isFinite(quoteDate.getTime())
      ? new Intl.DateTimeFormat(i18n.resolvedLanguage ?? i18n.language, {
          timeZone: "Europe/Athens",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          timeZoneName: "short",
        }).format(quoteDate)
      : null;
  const previousSession = isPreviousQuoteSession(quote, new Date());
  const showDailyChange = Boolean(quoteTime && !previousSession);
  const dailyNote = quoteTime
    ? t("portfolio.holdingOverview.quoteTime", { time: quoteTime })
    : t(
        quote
          ? "portfolio.holdingOverview.quoteTimeUnavailable"
          : "portfolio.holdingOverview.quoteUnavailable",
      );

  function amount(value: number) {
    return fmtCurrency(value, currency);
  }

  return (
    <div className="grid divide-y divide-border/60 border-t border-border/60 md:grid-cols-3 md:divide-x md:divide-y-0">
      <section className="min-w-0 px-4 py-4 sm:px-6 sm:py-5 md:row-span-4 md:grid md:grid-rows-subgrid">
        <h2 className="text-sm font-medium text-muted-foreground">
          {t("portfolio.holdingOverview.positionValue")}
        </h2>
        <p className="mt-1.5 text-3xl font-semibold leading-none tracking-tight text-foreground tabular-nums [overflow-wrap:anywhere] lg:text-[34px]">
          {amount(marketValue)}
        </p>
        <dl className="mt-4 space-y-2 border-t border-border/55 pt-3">
          <Detail label={t("portfolio.quantityHeld")}>
            {fmt(quantityHeld, { minimumFractionDigits: 0, maximumFractionDigits: 4 })}
          </Detail>
          <Detail label={t("portfolio.analytics.allocation")}>
            {fmt(allocationPct, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}%
          </Detail>
        </dl>
        {!quote && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t("portfolio.holdingOverview.costBasisEstimate")}
          </p>
        )}
      </section>

      <section className="min-w-0 bg-linear-to-b from-primary/[0.04] to-transparent to-75% px-4 py-4 sm:px-6 sm:py-5 md:row-span-4 md:grid md:grid-rows-subgrid">
        <h2 className="text-sm font-medium text-muted-foreground">
          {t("portfolio.summary.dayChange")}
        </h2>
        {showDailyChange ? (
          <Change amount={dailyChange} percent={dailyChangePct} currency={currency} />
        ) : (
          <p className="mt-1.5 flex min-h-8 items-center text-sm font-medium text-muted-foreground">
            {t("portfolio.holdingOverview.noDailyChange")}
          </p>
        )}
        <dl className="mt-4 space-y-2 border-t border-border/55 pt-3">
          <Detail label={t("portfolio.holdingOverview.latestPrice")}>
            {quote ? fmtCurrency(quote.regularMarketPrice, quote.currency) : "—"}
          </Detail>
          <Detail label={t("portfolio.holdingOverview.previousClose")}>
            {quote && quote.regularMarketPreviousClose > 0
              ? fmtCurrency(quote.regularMarketPreviousClose, quote.currency)
              : "—"}
          </Detail>
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">{dailyNote}</p>
      </section>

      <section className="min-w-0 px-4 py-4 sm:px-6 sm:py-5 md:row-span-4 md:grid md:grid-rows-subgrid">
        <h2 className="text-sm font-medium text-muted-foreground">
          {t("portfolio.summary.unrealized")}
        </h2>
        {quote ? (
          <Change amount={unrealized} percent={unrealizedPct} currency={currency} />
        ) : (
          <p className="mt-1.5 flex min-h-8 items-center text-2xl text-muted-foreground">—</p>
        )}
        <dl className="mt-4 space-y-2 border-t border-border/55 pt-3">
          <Detail label={t("portfolio.holdingOverview.averageCost")}>{amount(averagePrice)}</Detail>
          <Detail label={t("portfolio.holdingOverview.costBasis")}>{amount(costBasis)}</Detail>
        </dl>
      </section>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-foreground tabular-nums [overflow-wrap:anywhere]">
        {children}
      </dd>
    </div>
  );
}

function Change({
  amount,
  percent,
  currency,
}: {
  amount: number;
  percent: number;
  currency: string;
}) {
  const tone = amount > 0 ? "text-bull" : amount < 0 ? "text-bear" : "text-foreground";
  const tint = amount > 0 ? "bg-bull/10" : amount < 0 ? "bg-bear/10" : "bg-secondary/60";

  return (
    <p
      className={`mt-1.5 flex min-h-8 flex-wrap items-center gap-x-2.5 gap-y-1 tabular-nums ${tone}`}
    >
      <span className="min-w-0 text-2xl font-semibold leading-tight tracking-tight [overflow-wrap:anywhere] lg:text-[28px]">
        {amount > 0 ? "+" : ""}
        {fmtCurrency(amount, currency)}
      </span>
      <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${tint}`}>
        {fmtPct(percent)}
      </span>
    </p>
  );
}
