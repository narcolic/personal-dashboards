import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useLayerPosition } from "@/components/ui/useLayerPosition";
import { useOptionLayer } from "@/components/ui/useOptionLayer";
import { fmtCurrency, fmtPct } from "@/lib/portfolio/formatters";
import type { RealizedHolding } from "@/lib/portfolio/realized";

type RealizedSummary = {
  total: number;
  holdings: RealizedHolding[];
  cashAdjustment: number;
};

type SummaryValues = {
  totalValue: number;
  availableCash: number;
  flexEarnings?: number;
  dayChange: number;
  dayChangeUnavailable?: boolean;
  dayPct: number;
  unrealized: number;
  unrealizedPct: number;
  realized: RealizedSummary;
  currency: string;
};

function gainTone(value: number) {
  return value > 0 ? "text-bull" : value < 0 ? "text-bear" : "text-muted-foreground";
}

function signedCurrency(value: number, currency: string) {
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${fmtCurrency(Math.abs(value), currency)}`;
}

export function PortfolioSummary(values: SummaryValues) {
  const { t } = useTranslation();
  const zeroAmount = fmtCurrency(0, values.currency);
  const showCash = fmtCurrency(Math.abs(values.availableCash), values.currency) !== zeroAmount;
  const showFlex = values.flexEarnings !== undefined;
  const desktopColumns = showFlex
    ? showCash
      ? "sm:grid-cols-2 2xl:grid-cols-4"
      : "sm:grid-cols-3"
    : showCash
      ? "sm:grid-cols-3"
      : "sm:grid-cols-2";
  return (
    <div className="portfolio-summary overflow-hidden rounded-[20px] border border-border/45 bg-card/70 bg-[radial-gradient(ellipse_at_top_left,var(--summary-glow),transparent_65%)] p-5 font-analytics shadow-[0_16px_48px_-36px_rgba(0,0,0,0.35)] [--summary-glow:color-mix(in_oklab,var(--color-primary)_5%,transparent)] sm:p-7 lg:flex lg:items-center lg:gap-10">
      <div className={`min-w-0 lg:shrink-0 ${showFlex ? "lg:w-[30%]" : "lg:w-[36%]"}`}>
        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-primary" />
          {t("portfolio.summary.totalValue")}
        </div>
        <div className="mt-2 break-words text-[36px] font-semibold leading-[1.15] tracking-[-0.045em] text-foreground tabular-nums [overflow-wrap:anywhere] sm:text-[44px]">
          {fmtCurrency(values.totalValue, values.currency)}
        </div>
        {values.dayChangeUnavailable ? (
          <p className="mt-4 text-xs text-muted-foreground" title={t("mmf.dailyUnavailable")}>
            {t("mmf.dailyUnavailableShort")}
          </p>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm tabular-nums">
            <span className={`text-base font-medium ${gainTone(values.dayChange)}`}>
              {signedCurrency(values.dayChange, values.currency)}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${values.dayPct > 0 ? "bg-bull/10 text-bull" : values.dayPct < 0 ? "bg-bear/10 text-bear" : "bg-secondary/60 text-muted-foreground"}`}
            >
              {fmtPct(values.dayPct)}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("portfolio.summary.dayChange")}
            </span>
          </div>
        )}
      </div>
      <dl
        className={`mt-6 grid min-w-0 flex-1 grid-cols-2 gap-x-5 gap-y-5 border-t border-border/50 pt-5 ${desktopColumns} sm:grid-rows-[auto_auto_auto] sm:gap-y-2 lg:mt-0 lg:gap-x-7 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0`}
      >
        {showCash ? (
          <div className="col-span-full flex min-w-0 flex-wrap items-baseline justify-between gap-2 border-b border-border/40 pb-4 sm:col-span-1 sm:row-span-3 sm:grid sm:grid-rows-subgrid sm:border-0 sm:pb-0">
            <dt className="min-w-0 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
              {t("portfolio.summary.availableCash")}
            </dt>
            <dd className="min-w-0 break-words text-[22px] font-medium leading-tight tracking-tight text-foreground tabular-nums [overflow-wrap:anywhere] sm:mt-0 sm:text-[26px]">
              {fmtCurrency(values.availableCash, values.currency)}
            </dd>
          </div>
        ) : null}
        <div className="min-w-0 sm:row-span-3 sm:grid sm:grid-rows-subgrid">
          <dt className="text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            {t("portfolio.summary.unrealized")}
          </dt>
          <dd
            className={`mt-3 break-words text-[22px] font-medium leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:mt-0 sm:text-[26px] ${values.unrealized === 0 ? "text-foreground" : gainTone(values.unrealized)}`}
          >
            {signedCurrency(values.unrealized, values.currency)}
          </dd>
          <dd
            className={`mt-1.5 text-xs font-medium tabular-nums sm:mt-0 ${gainTone(values.unrealizedPct)}`}
          >
            {fmtPct(values.unrealizedPct)}
          </dd>
        </div>
        <div className="min-w-0 sm:row-span-3 sm:grid sm:grid-rows-subgrid">
          <dt className="flex items-start gap-1 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
            <span>{t("portfolio.summary.realized")}</span>
            <RealizedBreakdown realized={values.realized} currency={values.currency} />
          </dt>
          <dd
            className={`mt-3 break-words text-[22px] font-medium leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:mt-0 sm:text-[26px] ${values.realized.total === 0 ? "text-foreground" : gainTone(values.realized.total)}`}
          >
            {signedCurrency(values.realized.total, values.currency)}
          </dd>
        </div>
        {values.flexEarnings !== undefined && (
          <div className="min-w-0 sm:row-span-3 sm:grid sm:grid-rows-subgrid">
            <dt
              className="text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]"
              title={t("mmf.separateEarnings")}
            >
              {t("mmf.flexEarnings")}
            </dt>
            <dd
              className={`mt-3 break-words text-[22px] font-medium leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:mt-0 sm:text-[26px] ${values.flexEarnings === 0 ? "text-foreground" : gainTone(values.flexEarnings)}`}
            >
              {signedCurrency(values.flexEarnings, values.currency)}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function RealizedBreakdown({
  realized,
  currency,
}: {
  realized: RealizedSummary;
  currency: string;
}) {
  const { t } = useTranslation();
  const { id, open, triggerRef, layerRef, close, show } = useOptionLayer();
  const position = useLayerPosition(triggerRef, open, 320, 320);
  const [pinned, setPinned] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function cancelClose() {
    if (closeTimer.current !== null) clearTimeout(closeTimer.current);
  }

  function scheduleClose() {
    cancelClose();
    if (!pinned) closeTimer.current = setTimeout(close, 180);
  }

  useEffect(
    () => () => {
      if (closeTimer.current !== null) clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (open && pinned && position) layerRef.current?.focus({ preventScroll: true });
  }, [open, pinned, position, layerRef]);

  const label = t("portfolio.summary.realizedBreakdown");
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="-my-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          cancelClose();
          if (!open) {
            setPinned(false);
            show();
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") scheduleClose();
        }}
        onClick={() => {
          cancelClose();
          if (open && pinned) {
            setPinned(false);
            close();
          } else {
            setPinned(true);
            show();
          }
        }}
      >
        <span
          aria-hidden="true"
          className="flex h-4 w-4 items-center justify-center rounded-full border border-current text-[11px] font-medium leading-none"
        >
          i
        </span>
      </button>
      {open && position
        ? createPortal(
            <div
              ref={layerRef}
              id={id}
              role="region"
              aria-label={label}
              tabIndex={0}
              style={position}
              onPointerEnter={cancelClose}
              onPointerLeave={(event) => {
                if (event.pointerType === "mouse") scheduleClose();
              }}
              className="option-layer fixed z-[100] overflow-auto rounded-xl border border-border bg-popover p-4 font-analytics text-sm text-popover-foreground shadow-2xl focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <h3 className="mb-3 text-sm font-semibold">{label}</h3>
              {realized.holdings.length === 0 ? (
                <p className="mb-3 text-xs text-muted-foreground">
                  {t("portfolio.summary.noRealizedSales")}
                </p>
              ) : null}
              <dl className="space-y-2.5 tabular-nums">
                {realized.holdings.map((holding) => (
                  <div
                    key={holding.listingId}
                    className="flex items-baseline justify-between gap-3"
                  >
                    <dt className="min-w-0 break-words font-medium">
                      {holding.ticker}
                      {holding.market &&
                      realized.holdings.some(
                        (other) =>
                          other.listingId !== holding.listingId && other.ticker === holding.ticker,
                      ) ? (
                        <span className="ml-1 text-xs font-normal text-muted-foreground">
                          {holding.market}
                        </span>
                      ) : null}
                    </dt>
                    <dd className={`shrink-0 text-right font-medium ${gainTone(holding.pnl)}`}>
                      {signedCurrency(holding.pnl, currency)}
                    </dd>
                  </div>
                ))}
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-muted-foreground">
                    {t("portfolio.summary.cashAdjustments")}
                  </dt>
                  <dd
                    className={`shrink-0 text-right font-medium ${gainTone(realized.cashAdjustment)}`}
                  >
                    {signedCurrency(realized.cashAdjustment, currency)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 border-t border-border/70 pt-3 font-semibold">
                  <dt>{t("portfolio.total")}</dt>
                  <dd
                    className={`shrink-0 text-right ${realized.total === 0 ? "text-foreground" : gainTone(realized.total)}`}
                  >
                    {signedCurrency(realized.total, currency)}
                  </dd>
                </div>
              </dl>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
