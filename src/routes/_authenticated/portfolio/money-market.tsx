import { createFileRoute } from "@tanstack/react-router";
import { portfolioQueryKeys } from "@/lib/portfolio/queries";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TerminalCard } from "@/components/terminal/TerminalCard";
import { OptionMenu } from "@/components/ui/OptionMenu";
import { toast } from "sonner";
import { TerminalSelect } from "@/components/ui/TerminalSelect";
import { fmtCurrency } from "@/lib/portfolio/formatters";
import { listPortfolios } from "@/lib/portfolio/portfolios/api";
import {
  listFunds,
  moneyMarketKey,
  moneyMarketQuoteKey,
  revalueFunds,
  type FundPosition,
} from "@/lib/portfolio/moneyMarket/api";

import {
  AccountLabelForm,
  CreateForm,
  ActionForm,
  type Action,
} from "./components/MoneyMarketForms";

export const Route = createFileRoute("/_authenticated/portfolio/money-market")({
  component: MoneyMarketPage,
});
const toolbarButton =
  "inline-flex h-10 items-center justify-center rounded-lg border border-border/70 bg-card/70 px-4 text-sm font-medium transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";
const toolbarPrimary =
  "h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function MoneyMarketPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState("all");
  const funds = useQuery({
    queryKey: moneyMarketKey,
    queryFn: ({ signal }) => listFunds(signal),
    retry: false,
  });
  const portfolios = useQuery({
    queryKey: ["money-market-portfolios"],
    queryFn: ({ signal }) => listPortfolios(signal),
  });
  const invalidate = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: moneyMarketKey }),
      client.invalidateQueries({ queryKey: moneyMarketQuoteKey }),
      client.invalidateQueries({ queryKey: portfolioQueryKeys.cash }),
      client.invalidateQueries({ queryKey: portfolioQueryKeys.activity }),
    ]);
  };
  const refresh = useMutation({
    mutationFn: revalueFunds,
    onSuccess: async (result) => {
      await invalidate();
      if (!result.warnings.length) toast.success(t("mmf.rateRefreshed"));
    },
  });
  const visibleFunds = (funds.data ?? []).filter(
    (fund) => filter === "all" || fund.portfolioId === filter,
  );
  return (
    <div className="space-y-5">
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 sm:flex sm:flex-wrap sm:justify-between">
        <h1 className="order-1 font-analytics text-2xl font-semibold tracking-tight sm:order-none">
          {t("mmf.title")}
        </h1>
        <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          <div className="order-3 min-w-0 sm:order-none sm:w-52">
            <TerminalSelect
              modern
              ariaLabel={t("mmf.portfolio")}
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: t("mmf.all") },
                ...(portfolios.data ?? []).map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          </div>
          <button
            type="button"
            className={`${toolbarButton} order-4 sm:order-none`}
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            {refresh.isPending ? t("mmf.revaluing") : t("mmf.revalue")}
          </button>
          <button
            type="button"
            className={`${toolbarPrimary} order-2 sm:order-none`}
            onClick={() => setAdding(!adding)}
          >
            {t("mmf.add")}
          </button>
        </div>
      </header>
      {refresh.isError && (
        <p role="alert" className="text-sm text-destructive">
          {refresh.error.message}
        </p>
      )}
      {refresh.data && !refresh.isPending && !!refresh.data.warnings.length && (
        <details className="text-xs text-amber-500">
          <summary className="cursor-pointer">{t("mmf.rateRefreshFailed")}</summary>
          {refresh.data.warnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </details>
      )}
      {adding && (
        <TerminalCard title={t("mmf.add")}>
          <CreateForm
            defaultPortfolioId={filter === "all" ? null : filter}
            portfolios={portfolios.data ?? []}
            onDone={() => {
              setAdding(false);
              void invalidate();
            }}
            onCancel={() => setAdding(false)}
          />
        </TerminalCard>
      )}
      {funds.isLoading ? (
        <p>{t("mmf.loading")}</p>
      ) : funds.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {funds.error.message}
        </p>
      ) : visibleFunds.length === 0 ? (
        <TerminalCard>
          <p className="text-sm text-muted-foreground">{t("mmf.empty")}</p>
        </TerminalCard>
      ) : (
        <div className="space-y-3">
          {visibleFunds.map((fund) => (
            <FundCard key={fund.id} fund={fund} onDone={() => void invalidate()} />
          ))}
        </div>
      )}
    </div>
  );
}
function FundCard({ fund, onDone }: { fund: FundPosition; onDone: () => void }) {
  const { t } = useTranslation();
  const [action, setAction] = useState<Action | "Label" | null>(null);
  const finishAction = () => {
    setAction(null);
    onDone();
  };
  const v = fund.valuation;
  const money = (n: number) => fmtCurrency(n, fund.currency);
  const rate = fund.netApy;
  const balanceStatus = v.isIncomplete
    ? t("mmf.incomplete")
    : v.asOf === v.lastConfirmation
      ? t("mmf.confirmed")
      : t("mmf.estimated");
  const earningsTone = (value: number | null) =>
    value === null
      ? "text-muted-foreground"
      : value > 0
        ? "text-bull"
        : value < 0
          ? "text-bear"
          : "text-foreground";
  const monthlyEarnings = v.monthlyEarnings ?? null;
  const openedThisMonth = fund.openingDate.slice(0, 7) === v.asOf.slice(0, 7);
  const monthNote =
    monthlyEarnings === null
      ? t("mmf.monthlyUnavailable")
      : openedThisMonth
        ? t("mmf.trackedSince", { date: fund.openingDate })
        : null;
  const detailMetrics = [
    [t("mmf.contributions"), money(v.netContributions)],
    [t("mmf.confirmedEarnings"), money(v.confirmedEarnings)],
    [t("mmf.estimatedEarnings"), money(v.accruedSinceConfirmation)],
    [t("mmf.pending"), money(v.pendingEarnings)],
    [t("mmf.invested"), money(v.investedBalance)],
    [t("mmf.daily"), rate === null ? "\u2014" : money((v.investedBalance * rate) / 100 / 365)],
    [t("mmf.annual"), rate === null ? "\u2014" : money((v.investedBalance * rate) / 100)],
    [t("mmf.lastConfirmation"), v.lastConfirmation],
    [t("mmf.rateDate"), fund.rateDate ?? "\u2014"],
  ];
  const actions: (Action | "Label")[] = [
    "Deposit",
    "Withdrawal",
    "Reconcile",
    "Plan",
    "Rate",
    "Label",
  ];
  const accountDescription =
    fund.accountLabel === fund.portfolioName
      ? fund.accountLabel
      : `${fund.accountLabel} / ${fund.portfolioName}`;
  return (
    <TerminalCard className="font-analytics rounded-[20px]!" bodyClassName="p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">
            {fund.currency} <span className="text-muted-foreground font-normal">/</span> {fund.plan}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground truncate" title={accountDescription}>
            {accountDescription}
          </p>
        </div>
        <div className="shrink-0">
          <OptionMenu
            label={t("mmf.fundActions")}
            className={toolbarButton}
            items={actions.map((a) => ({
              label: t(`mmf.action.${a}`),
              onSelect: () => setAction(a),
            }))}
          >
            {t("mmf.fundActions")}
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              className="ml-2"
            >
              <path
                d="m4 6 4 4 4-4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </OptionMenu>
        </div>
      </div>
      <div className="mt-6 grid items-center gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] lg:gap-8">
        <div className="min-w-0">
          <p className="text-sm font-medium text-muted-foreground">{t("mmf.actualBalance")}</p>
          <p className="mt-1.5 text-[34px] font-semibold leading-tight tracking-[-0.045em] tabular-nums [overflow-wrap:anywhere] sm:text-[40px]">
            {money(v.balance)}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-sm font-medium text-primary tabular-nums">
              {rate === null ? "\u2014" : `${rate.toFixed(2)}%`} {t("mmf.netApy")}
            </span>
            <span
              className={`text-xs ${v.isIncomplete ? "text-amber-500" : "text-muted-foreground"}`}
            >
              {balanceStatus}
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-2 divide-x divide-border/60 rounded-2xl border border-border/50 bg-secondary/30 py-4 sm:py-5">
          <div className="min-w-0 px-3 sm:px-5">
            <dt className="text-sm font-medium text-muted-foreground">
              {t("mmf.monthlyEarnings")}
            </dt>
            <dd
              className={`mt-2 text-2xl font-semibold leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-[28px] ${earningsTone(monthlyEarnings)}`}
            >
              {monthlyEarnings === null ? "\u2014" : money(monthlyEarnings)}
            </dd>
            {monthNote && <dd className="mt-1.5 text-xs text-muted-foreground">{monthNote}</dd>}
          </div>
          <div className="min-w-0 px-3 sm:px-5">
            <dt className="text-sm font-medium text-muted-foreground">
              {t("mmf.allTimeEarnings")}
            </dt>
            <dd
              className={`mt-2 text-2xl font-semibold leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-[28px] ${earningsTone(v.totalEarnings)}`}
            >
              {money(v.totalEarnings)}
            </dd>
          </div>
        </dl>
      </div>
      {action && (
        <div className="mt-4 border-t border-border/50 pt-3 space-y-3">
          <h3 className="text-sm font-semibold">{t(`mmf.action.${action}`)}</h3>
          {action === "Label" ? (
            <AccountLabelForm fund={fund} onDone={finishAction} onCancel={() => setAction(null)} />
          ) : (
            <ActionForm
              key={action}
              fund={fund}
              action={action}
              onDone={finishAction}
              onCancel={() => setAction(null)}
            />
          )}
        </div>
      )}
      <details className="mt-5 border-t border-border/50 pt-4 text-xs text-muted-foreground">
        <summary className="cursor-pointer hover:text-foreground">{t("mmf.details")}</summary>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {detailMetrics.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt>{label}</dt>
              {value && (
                <dd className="mt-1 text-sm font-medium text-foreground tabular-nums">{value}</dd>
              )}
            </div>
          ))}
        </dl>
        {(v.missingRateDays > 0 || v.carriedForwardDays > 0 || v.estimatedSplit) && (
          <p className="mt-3">
            {t("mmf.carried", { count: v.carriedForwardDays })} /{" "}
            {t("mmf.missing", { count: v.missingRateDays })}
            {v.estimatedSplit ? ` / ${t("mmf.split")}` : ""}
          </p>
        )}
        {fund.events.length > 0 && (
          <div className="mt-4 border-t border-border/50 pt-3">
            <h3 className="font-medium text-foreground">{t("mmf.history")}</h3>
            <div className="mt-2 space-y-2">
              {[...fund.events].reverse().map((e) => (
                <div
                  key={e.id}
                  className="flex justify-between gap-3 border-b border-border/50 py-2"
                >
                  <span>
                    {e.date} / {t(`mmf.action.${e.kind}`)}
                    {e.kind !== "Reconcile" && (
                      <span className="block">
                        {e.cashAmount > 0
                          ? `${t("mmf.portfolioCash")}: ${money(e.cashAmount)}`
                          : t("mmf.external")}
                      </span>
                    )}
                    {e.notes && <span className="block">{e.notes}</span>}
                  </span>
                  <span className="text-foreground tabular-nums">
                    {money(e.amount)}
                    {e.adjustment !== null && (
                      <span className="block text-muted-foreground">
                        {t("mmf.adjustment")}: {money(e.adjustment)}
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </details>
    </TerminalCard>
  );
}
