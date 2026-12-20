import { moneyMarketKey } from "@/lib/portfolio/moneyMarket/api";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { mapCsvRows, parseCSV } from "@/lib/csv";
import { normalizeTicker, type TickerSuggestion } from "@/lib/portfolio/tickerCatalog";
import { createPortfolio } from "@/lib/portfolio/portfolios/api";
import { invalidatePortfolioData } from "@/lib/portfolio/queries";
import {
  createTransaction,
  deleteTransaction,
  deleteTransactions,
  importTransactions,
  type ImportedTransactionInput,
  type TransactionInputType,
  updateTransaction,
} from "@/lib/portfolio/transactions/api";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { OptionMenu } from "@/components/ui/OptionMenu";
import { useActivity } from "@/routes/_authenticated/portfolio/hooks/useActivity";
import { listPortfolios } from "@/lib/portfolio/portfolios/api";
import { useQuery } from "@tanstack/react-query";
import { portfolioQueryKeys } from "@/lib/portfolio/queries";
import type {
  ActivitySortKey,
  ActivityTransaction,
  ActivityRow,
} from "@/lib/portfolio/activity/api";
import { TerminalSelect } from "@/components/ui/TerminalSelect";
import { TransactionsTable } from "@/routes/_authenticated/portfolio/components/TransactionsTable";
import { TransactionEditor } from "@/routes/_authenticated/portfolio/components/TransactionEditor";
import { type PortfolioRecord } from "@/routes/_authenticated/portfolio/hooks/usePortfolioData";
import { useTickerCatalog } from "@/routes/_authenticated/portfolio/hooks/useTickerCatalog";
import { usePortfolioCash } from "@/routes/_authenticated/portfolio/hooks/usePortfolioCash";
import { withdrawPortfolioCash, type PortfolioCashBalance } from "@/lib/portfolio/cash/api";

const ASSET_TYPES = ["stock", "etf", "crypto", "bond", "fund", "other"] as const;
const TRANSACTIONS_PAGE_SIZE = 25;
const ALL_FILTER = "__all__";
const EMPTY_PORTFOLIOS: PortfolioRecord[] = [];
const EMPTY_ACTIVITY: ActivityRow[] = [];
const today = () => new Date().toISOString().slice(0, 10);

const empty = (): TransactionInputType => ({
  ticker: "",
  action: "buy",
  name: "",
  asset_type: "stock",
  market: null,
  currency: "USD",
  shares: 0,
  price: 0,
  transaction_date: today(),
  notes: "",
  portfolio_id: null,
  security_listing_id: null,
  use_available_cash: false,
  fee_amount: 0,
});

type DeleteDialogState = {
  kind: "transaction" | "bulk-transactions";
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
};

export function ActivityPage({
  openAddTransaction = false,
  onAddHandled,
}: {
  openAddTransaction?: boolean;
  onAddHandled?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [editing, setEditing] = useState<
    (TransactionInputType & { id?: string; cash_used?: number }) | null
  >(() => (openAddTransaction ? empty() : null));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleteDialog, setDeleteDialog] = useState<DeleteDialogState | null>(null);
  const [page, setPage] = useState(1);
  const [tickerFilter, setTickerFilter] = useState("");
  const [portfolioFilter, setPortfolioFilter] = useState(ALL_FILTER);
  const [typeFilter, setTypeFilter] = useState(ALL_FILTER);
  const [currencyFilter, setCurrencyFilter] = useState(ALL_FILTER);
  const [dateFromFilter, setDateFromFilter] = useState("");
  const [dateToFilter, setDateToFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [showImportHelp, setShowImportHelp] = useState(false);
  const [withdrawing, setWithdrawing] = useState<PortfolioCashBalance | null>(null);

  const [sortKey, setSortKey] = useState<ActivitySortKey>("transaction_date");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const portfoliosQ = useQuery({
    queryKey: portfolioQueryKeys.portfolios,
    queryFn: ({ signal }) => listPortfolios(signal),
  });
  const portfolios = portfoliosQ.data ?? EMPTY_PORTFOLIOS;
  const activityQ = useActivity({
    ticker: tickerFilter.trim() || undefined,
    portfolioId: portfolioFilter === ALL_FILTER ? undefined : portfolioFilter,
    assetType: typeFilter === ALL_FILTER ? undefined : typeFilter,
    currency: currencyFilter === ALL_FILTER ? undefined : currencyFilter,
    dateFrom: dateFromFilter || undefined,
    dateTo: dateToFilter || undefined,
    page,
    pageSize: TRANSACTIONS_PAGE_SIZE,
    sort: sortKey,
    direction: sortDirection,
  });
  const { tickerCatalog } = useTickerCatalog();
  const cashQ = usePortfolioCash();
  const data = activityQ.data?.rows ?? EMPTY_ACTIVITY;
  const transactionData = useMemo(
    () => data.filter((row): row is ActivityTransaction => row.kind === "transaction"),
    [data],
  );
  const transactionCount = activityQ.data?.count ?? 0;
  const isLoading = activityQ.isLoading;
  const newDraft = () => ({
    ...empty(),
    portfolio_id: portfolios.some((p) => p.id === portfolioFilter)
      ? portfolioFilter
      : portfolios.length === 1
        ? portfolios[0].id
        : null,
  });
  const pageCount = Math.max(1, Math.ceil(transactionCount / TRANSACTIONS_PAGE_SIZE));
  const pageStart = transactionCount === 0 ? 0 : (page - 1) * TRANSACTIONS_PAGE_SIZE + 1;
  const pageEnd = Math.min(page * TRANSACTIONS_PAGE_SIZE, transactionCount);
  const tickerSuggestions = useMemo(() => {
    const map = new Map<string, TickerSuggestion>();

    for (const row of transactionData) {
      const ticker = normalizeTicker(row.ticker);
      if (!ticker || map.has(ticker)) continue;
      map.set(ticker, {
        ticker,
        name: row.name ?? null,
        asset_type: row.asset_type ?? null,
        market: row.market ?? null,
        currency: row.currency ?? null,
        security_listing_id: row.security_listing_id,
      });
    }

    for (const row of tickerCatalog) {
      if (!row.security) {
        throw new Error(`Canonical security metadata is missing for catalog row ${row.id}.`);
      }
      const ticker = normalizeTicker(row.security.symbol);
      if (!ticker) continue;
      map.set(ticker, {
        ticker,
        name: row.security.name,
        asset_type: row.security.securityType,
        market: row.security.exchangeName ?? row.security.exchangeMic,
        currency: row.security.tradingCurrency,
        security_listing_id: row.security.listingId,
      });
    }

    return Array.from(map.values()).sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [transactionData, tickerCatalog]);
  const currencyOptions = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...data.map((row) => (row.currency || "").toUpperCase()),
            ...tickerCatalog.map((row) => (row.currency || "").toUpperCase()),
            "EUR",
            "USD",
            "GBP",
          ].filter(Boolean),
        ),
      ).sort(),
    [data, tickerCatalog],
  );

  const invalidate = () => {
    invalidatePortfolioData(qc);
  };

  const portfolioName = useMemo(() => {
    const map = new Map(portfolios.map((p) => [p.id, p.name]));
    return (id: string | null) => (id ? (map.get(id) ?? "-") : t("portfolio.unassigned"));
  }, [portfolios, t]);

  const createM = useMutation({
    mutationFn: async (value: TransactionInputType) => {
      await createTransaction(value);
    },
    onSuccess: () => {
      invalidate();
      setPage(1);
      setEditing(null);
      if (openAddTransaction) onAddHandled?.();
      toast.success(t("portfolio.transactionAdded"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const updateM = useMutation({
    mutationFn: async (value: TransactionInputType & { id: string }) => {
      const { id, ...rest } = value;
      await updateTransaction(id, rest);
    },
    onSuccess: () => {
      invalidate();
      setEditing(null);
      toast.success(t("portfolio.updated"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const deleteM = useMutation({
    mutationFn: async (id: string) => {
      await deleteTransaction(id);
    },
    onSuccess: () => {
      if (data.length === 1 && page > 1) {
        setPage((current) => current - 1);
      }
      invalidate();
      setDeleteDialog(null);
      toast.success(t("portfolio.removed"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const bulkDeleteM = useMutation({
    mutationFn: async (ids: string[]) => {
      return deleteTransactions(ids);
    },
    onSuccess: (result) => {
      if (result.deleted >= data.length && page > 1) {
        setPage((current) => current - 1);
      }
      invalidate();
      setDeleteDialog(null);
      setSelected(new Set());
      toast.success(t("portfolio.deletedTransactions", { count: result.deleted }));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const importM = useMutation({
    mutationFn: async (file: File) => {
      const text = await file.text();
      const parsed = parseCSV(text);
      const { rows, errors } = mapCsvRows(parsed);

      if (errors.length > 0) {
        errors.slice(0, 3).forEach((error) => toast.error(error));
      }
      if (rows.length === 0) {
        throw new Error(t("portfolio.noValidRows"));
      }

      const payload: ImportedTransactionInput[] = rows.map((row) => ({
        ticker: row.ticker,
        name: row.name ?? null,
        asset_type: (ASSET_TYPES as readonly string[]).includes(row.asset_type ?? "")
          ? (row.asset_type as TransactionInputType["asset_type"])
          : "stock",
        market: null,
        currency: row.currency ?? "USD",
        shares: row.shares,
        price: row.price,
        transaction_date: row.transaction_date,
        notes: row.notes ?? null,
        portfolio_name: row.portfolio?.trim() ?? "",
      }));

      return importTransactions(payload, t("portfolio.importedViaCsv"));
    },
    onSuccess: (result) => {
      invalidate();
      setPage(1);
      toast.success(t("portfolio.importedTransactions", { count: result.inserted }));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const withdrawM = useMutation({
    mutationFn: withdrawPortfolioCash,
    onSuccess: () => {
      invalidate();
      setWithdrawing(null);
      toast.success(t("portfolio.cashWithdrawn"));
    },
    onError: (e: Error) => {
      void qc.invalidateQueries({ queryKey: portfolioQueryKeys.cash });
      toast.error(e.message);
    },
  });

  const activeFilterCount =
    Number(portfolioFilter !== ALL_FILTER) +
    Number(typeFilter !== ALL_FILTER) +
    Number(currencyFilter !== ALL_FILTER) +
    Number(Boolean(dateFromFilter)) +
    Number(Boolean(dateToFilter));

  const clearFilters = () => {
    setTickerFilter("");
    setPortfolioFilter(ALL_FILTER);
    setTypeFilter(ALL_FILTER);
    setCurrencyFilter(ALL_FILTER);
    setDateFromFilter("");
    setDateToFilter("");
    setPage(1);
    setSelected(new Set());
  };

  const updateFilter = (update: () => void) => {
    update();
    setPage(1);
    setSelected(new Set());
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <div className="flex flex-wrap justify-end gap-2">
          {(cashQ.data ?? []).some((row) => row.availableAmount > 0) ? (
            <OptionMenu
              label={t("portfolio.withdrawCash")}
              width={280}
              className="flex h-10 items-center rounded-lg border border-border/70 bg-card/70 px-4 text-xs font-bold uppercase tracking-[0.1em] hover:border-primary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              items={(cashQ.data ?? [])
                .filter((row) => row.availableAmount > 0)
                .map((row) => ({
                  label: (
                    <>
                      <span className="font-bold">
                        {fmtCash(row.availableAmount, row.currency)}
                      </span>
                      <span className="ml-2 text-muted-foreground">
                        {portfolioName(row.portfolioId)}
                      </span>
                    </>
                  ),
                  onSelect: () => setWithdrawing(row),
                }))}
            >
              {t("portfolio.withdrawCash")}
            </OptionMenu>
          ) : null}
          <button
            type="button"
            onClick={() => setShowImportHelp(true)}
            aria-label={t("portfolio.uploadCsv")}
            title={t("portfolio.uploadCsv")}
            aria-haspopup="dialog"
            aria-expanded={showImportHelp}
            aria-controls={showImportHelp ? "csv-import-dialog" : undefined}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-border/70 bg-card/70 text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <svg
              aria-hidden="true"
              focusable="false"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 16V3m-5 5 5-5 5 5M4 16v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
            </svg>
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.focus();
              createM.reset();
              updateM.reset();
              setEditing(newDraft());
            }}
            className="h-10 rounded-lg bg-primary px-4 text-xs font-bold uppercase tracking-[0.12em] text-primary-foreground shadow-[0_10px_28px_-16px_var(--color-primary)] transition-all hover:-translate-y-0.5 hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {t("portfolio.addTransactionAction")}
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) importM.mutate(file);
          event.target.value = "";
        }}
      />

      <section className="analytics-panel rounded-[10px] border border-border/70 bg-card/70 p-3 shadow-[0_16px_45px_-38px_rgba(0,0,0,0.9)]">
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="min-w-0 flex-1">
            <span className="sr-only">{t("portfolio.tickerSearch")}</span>
            <input
              value={tickerFilter}
              onChange={(event) => updateFilter(() => setTickerFilter(event.target.value))}
              placeholder={t("portfolio.activitySearchPlaceholder")}
              className="h-10 w-full rounded-lg border border-border/70 bg-background/70 px-3 text-sm outline-none transition-colors hover:border-primary/60 focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/30"
            />
          </label>
          <button
            type="button"
            onClick={() => setShowFilters((visible) => !visible)}
            aria-expanded={showFilters}
            className={`h-10 rounded-lg border px-4 text-xs uppercase tracking-[0.12em] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
              showFilters || activeFilterCount
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border/70 bg-background/50 text-muted-foreground hover:border-primary/60 hover:text-foreground"
            }`}
          >
            {t("portfolio.filters")} {activeFilterCount ? `(${activeFilterCount})` : ""}
          </button>
        </div>

        {showFilters ? (
          <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border/60 pt-4 sm:grid-cols-2 xl:grid-cols-4">
            <ActivityFilterSelect
              label={t("portfolio.portfolio")}
              value={portfolioFilter}
              onChange={(value) => updateFilter(() => setPortfolioFilter(value))}
              options={portfolios.map((portfolio) => ({
                value: portfolio.id,
                label: portfolio.name,
              }))}
              allLabel={t("portfolio.all")}
            />
            <ActivityFilterSelect
              label={t("portfolio.type")}
              value={typeFilter}
              onChange={(value) => updateFilter(() => setTypeFilter(value))}
              options={[
                ...ASSET_TYPES.map((type) => ({ value: String(type), label: String(type) })),
                { value: "money_market", label: t("mmf.title") },
              ]}
              allLabel={t("portfolio.all")}
            />
            <ActivityFilterSelect
              label={t("portfolio.currency")}
              value={currencyFilter}
              onChange={(value) => updateFilter(() => setCurrencyFilter(value))}
              options={currencyOptions.map((currency) => ({ value: currency, label: currency }))}
              allLabel={t("portfolio.all")}
            />
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">
                  {t("portfolio.dateFrom")}
                </span>
                <input
                  type="date"
                  value={dateFromFilter}
                  onChange={(event) => updateFilter(() => setDateFromFilter(event.target.value))}
                  className="h-10 w-full rounded-lg border border-border/70 bg-background/70 px-2 text-sm outline-none focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/30"
                />
              </label>
              <label className="space-y-1">
                <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">
                  {t("portfolio.dateTo")}
                </span>
                <input
                  type="date"
                  value={dateToFilter}
                  onChange={(event) => updateFilter(() => setDateToFilter(event.target.value))}
                  className="h-10 w-full rounded-lg border border-border/70 bg-background/70 px-2 text-sm outline-none focus-visible:border-primary focus-visible:ring-1 focus-visible:ring-primary/30"
                />
              </label>
            </div>
            <div className="sm:col-span-2 xl:col-span-4 flex justify-end">
              <button
                type="button"
                onClick={clearFilters}
                className="text-xs uppercase tracking-[0.12em] text-muted-foreground hover:text-primary"
              >
                {t("portfolio.clearFilters")}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-[10px] border border-bear/30 bg-bear/5 px-4 py-3 text-xs shadow-[0_16px_45px_-38px_rgba(0,0,0,0.9)]">
          <span className="font-bold uppercase tracking-widest text-bear">
            {t("portfolio.selectedCount", { count: selected.size })}
          </span>
          <button
            onClick={() => {
              const ids = Array.from(selected);
              setDeleteDialog({
                kind: "bulk-transactions",
                title: t("portfolio.deleteSelected"),
                description: t("portfolio.deleteTransactionsConfirm", { count: selected.size }),
                confirmLabel: t("common.delete"),
                onConfirm: () => bulkDeleteM.mutate(ids),
              });
            }}
            disabled={bulkDeleteM.isPending}
            className="rounded-md border border-bear/60 px-3 py-1.5 text-xs uppercase tracking-[0.1em] text-bear transition-colors hover:bg-bear hover:text-primary-foreground disabled:opacity-50"
          >
            {bulkDeleteM.isPending ? t("portfolio.deleting") : t("portfolio.deleteSelected")}
          </button>
          <button
            onClick={() => setSelected(new Set())}
            className="text-xs uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground"
          >
            {t("portfolio.cancel")}
          </button>
        </div>
      )}

      {activityQ.isError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive"
        >
          {activityQ.error.message}
          <button type="button" onClick={() => void activityQ.refetch()} className="ml-3 underline">
            {t("portfolio.editor.retry")}
          </button>
        </div>
      ) : null}
      <TransactionsTable
        sortKey={sortKey}
        sortDirection={sortDirection}
        onSort={(key) => {
          setSortKey(key);
          setSortDirection(sortKey === key && sortDirection === "asc" ? "desc" : "asc");
          setPage(1);
          setSelected(new Set());
        }}
        data={data}
        isLoading={isLoading}
        selected={selected}
        setSelected={setSelected}
        portfolioName={portfolioName}
        setEditing={(next) => {
          createM.reset();
          updateM.reset();
          setEditing(next);
        }}
        onDelete={(id, ticker, transactionDate) => {
          setDeleteDialog({
            kind: "transaction",
            title: t("common.delete"),
            description: t("portfolio.deleteTransactionConfirm", { ticker, date: transactionDate }),
            confirmLabel: t("common.delete"),
            onConfirm: () => deleteM.mutate(id),
          });
        }}
      />

      {transactionCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-border/70 bg-card/70 px-4 py-3 text-xs uppercase tracking-[0.1em] text-muted-foreground shadow-[0_16px_45px_-38px_rgba(0,0,0,0.9)]">
          <div>
            {t("portfolio.activityRange", {
              start: pageStart,
              end: pageEnd,
              total: transactionCount,
            })}
          </div>
          <div className="flex items-center gap-2">
            <span>{t("portfolio.pageStatus", { page, total: pageCount })}</span>
            <button
              type="button"
              onClick={() => {
                setSelected(new Set());
                setPage((current) => Math.max(1, current - 1));
              }}
              disabled={page <= 1}
              className="rounded-md border border-border/70 bg-background/40 px-3 py-1.5 text-xs uppercase tracking-[0.1em] text-foreground transition-colors hover:border-primary/60 disabled:opacity-40"
            >
              {t("portfolio.previousPage")}
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected(new Set());
                setPage((current) => Math.min(pageCount, current + 1));
              }}
              disabled={page >= pageCount}
              className="rounded-md border border-border/70 bg-background/40 px-3 py-1.5 text-xs uppercase tracking-[0.1em] text-foreground transition-colors hover:border-primary/60 disabled:opacity-40"
            >
              {t("portfolio.nextPage")}
            </button>
          </div>
        </div>
      )}

      {editing && (
        <TransactionEditor
          value={editing}
          portfolios={portfolios}
          tickerSuggestions={tickerSuggestions}
          cashBalances={cashQ.data ?? []}
          onClose={() => {
            setEditing(null);
            if (openAddTransaction) onAddHandled?.();
          }}
          busy={createM.isPending || updateM.isPending}
          error={(editing.id ? updateM.error : createM.error)?.message}
          defaultPortfolioId={newDraft().portfolio_id}
          portfoliosLoading={portfoliosQ.isLoading}
          onCreatePortfolio={async (name) => {
            const result = await createPortfolio({ name });
            await qc.invalidateQueries({ queryKey: portfolioQueryKeys.portfolios });
            invalidate();
            return result.id;
          }}
          onMoneyMarketSaved={() => {
            void qc.invalidateQueries({ queryKey: moneyMarketKey });
            invalidate();
            setPage(1);
            setEditing(null);
            if (openAddTransaction) onAddHandled?.();
            toast.success(t("portfolio.transactionAdded"));
          }}
          onSave={(value) => {
            if (editing.id) updateM.mutate({ ...value, id: editing.id });
            else createM.mutate(value);
          }}
        />
      )}

      {showImportHelp ? (
        <ImportCsvDialog
          busy={importM.isPending}
          onClose={() => setShowImportHelp(false)}
          onChoose={() => {
            setShowImportHelp(false);
            fileRef.current?.click();
          }}
        />
      ) : null}

      {withdrawing ? (
        <WithdrawalDialog
          balance={withdrawing}
          portfolioLabel={portfolioName(withdrawing.portfolioId)}
          busy={withdrawM.isPending}
          onClose={() => setWithdrawing(null)}
          onSubmit={(values) =>
            withdrawM.mutate({
              portfolio_id: withdrawing.portfolioId,
              currency: withdrawing.currency,
              ...values,
            })
          }
        />
      ) : null}

      <ConfirmDialog
        open={deleteDialog != null}
        title={deleteDialog?.title ?? t("common.delete")}
        description={deleteDialog?.description ?? ""}
        confirmLabel={deleteDialog?.confirmLabel ?? t("common.delete")}
        isConfirming={
          deleteDialog?.kind === "transaction" ? deleteM.isPending : bulkDeleteM.isPending
        }
        onCancel={() => setDeleteDialog(null)}
        onConfirm={() => deleteDialog?.onConfirm()}
      />
    </div>
  );
}

function fmtCash(value: number, currency: string) {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(value);
}

function WithdrawalDialog({
  balance,
  portfolioLabel,
  busy,
  onClose,
  onSubmit,
}: {
  balance: PortfolioCashBalance;
  portfolioLabel: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (
    values: Omit<Parameters<typeof withdrawPortfolioCash>[0], "portfolio_id" | "currency">,
  ) => void;
}) {
  const { t } = useTranslation();
  const [enteredAmount, setEnteredAmount] = useState<string | null>(null);
  const [fee, setFee] = useState("");
  const [clearBalance, setClearBalance] = useState(false);
  const [withdrawalDate, setWithdrawalDate] = useState(today());
  const [notes, setNotes] = useState("");
  const datedCash = usePortfolioCash(withdrawalDate);
  const available =
    datedCash.data?.find(
      (row) => row.portfolioId === balance.portfolioId && row.currency === balance.currency,
    )?.availableAmount ?? 0;
  const amount = enteredAmount ?? String(datedCash.data ? available : balance.availableAmount);
  const gross = Number(amount);
  const feeAmount = Number(fee);
  const validAmounts =
    gross >= 0.01 && gross <= 1_000_000_000 && feeAmount >= 0 && feeAmount < gross;
  const canAdjustBalance =
    Boolean(withdrawalDate) &&
    datedCash.isSuccess &&
    available > 0 &&
    gross > 0 &&
    gross !== available;
  const reconcile = canAdjustBalance && clearBalance;
  const canSubmit =
    !busy &&
    datedCash.isSuccess &&
    Boolean(withdrawalDate) &&
    validAmounts &&
    (reconcile || gross <= available);
  const inputClass =
    "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground";
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="withdrawal-dialog-title"
      className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-background/80 p-4 backdrop-blur sm:items-center"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          onSubmit({
            amount: gross,
            fee_amount: feeAmount,
            reconcile_balance: reconcile ? available : undefined,
            withdrawal_date: withdrawalDate,
            notes: notes.trim() || null,
          });
        }}
        className="analytics-panel w-full max-w-md space-y-4 rounded-xl border border-border/70 bg-card p-5 shadow-2xl"
      >
        <div>
          <h2
            id="withdrawal-dialog-title"
            className="text-xs uppercase tracking-[0.16em] text-primary"
          >
            {t("portfolio.withdrawCash")}
          </h2>
          <p className="mt-2 text-xs text-muted-foreground">
            {portfolioLabel} · {balance.currency}
            {canAdjustBalance
              ? ` · ${t("portfolio.availableCashAmount", { amount: fmtCash(available, balance.currency) })}`
              : ""}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-xs uppercase tracking-[0.1em] text-muted-foreground">
            {t("portfolio.withdrawalAmount")}
            <input
              type="number"
              required
              min="0.01"
              max="1000000000"
              step="0.01"
              value={amount}
              onChange={(event) => setEnteredAmount(event.target.value)}
              className={inputClass}
            />
          </label>
          <label className="block text-xs uppercase tracking-[0.1em] text-muted-foreground">
            {t("portfolio.withdrawalFee")}
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="0.00"
              value={fee}
              onChange={(event) => setFee(event.target.value)}
              className={inputClass}
            />
          </label>
        </div>
        <label className="block text-xs uppercase tracking-[0.1em] text-muted-foreground">
          {t("portfolio.date")}
          <input
            type="date"
            required
            value={withdrawalDate}
            onChange={(event) => setWithdrawalDate(event.target.value)}
            className={inputClass}
          />
        </label>
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer">{t("portfolio.notes")}</summary>
          <textarea
            rows={2}
            maxLength={500}
            aria-label={t("portfolio.notes")}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            className={inputClass}
          />
        </details>
        {canAdjustBalance ? (
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={clearBalance}
              onChange={(event) => setClearBalance(event.target.checked)}
              className="accent-primary"
            />
            {t("portfolio.withdrawalClearBalance")}
          </label>
        ) : null}
        <div className="space-y-1 text-xs text-muted-foreground empty:hidden" aria-live="polite">
          {datedCash.isError ? (
            <button type="button" className="underline" onClick={() => void datedCash.refetch()}>
              {t("portfolio.withdrawalBalanceRetry")}
            </button>
          ) : !datedCash.isSuccess && withdrawalDate ? (
            <p>{t("common.loading")}</p>
          ) : null}
          {fee && feeAmount >= gross ? <p>{t("portfolio.withdrawalFeeTooHigh")}</p> : null}
          {canAdjustBalance && gross > available && !reconcile ? (
            <p>{t("portfolio.withdrawalOverBalance")}</p>
          ) : null}
          {withdrawalDate && datedCash.isSuccess && available <= 0 ? (
            <p>{t("portfolio.withdrawalNoBalance")}</p>
          ) : null}
          {validAmounts && feeAmount > 0 ? (
            <p>
              {t("portfolio.withdrawalReceived", {
                amount: fmtCash(gross - feeAmount, balance.currency),
              })}
            </p>
          ) : null}
          {validAmounts && reconcile ? (
            <p>
              {t("portfolio.withdrawalAdjustment", {
                amount: fmtCash(gross - available, balance.currency),
              })}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-2 text-xs uppercase">
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={!canSubmit}
            className="rounded-lg bg-primary px-4 py-2 text-xs font-bold uppercase text-primary-foreground disabled:opacity-50"
          >
            {busy ? t("portfolio.saving") : t("portfolio.withdrawalSubmit")}
          </button>
        </div>
      </form>
    </div>
  );
}

function ActivityFilterSelect({
  label,
  value,
  options,
  allLabel,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  allLabel: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <span className="text-xs uppercase tracking-[0.12em] text-muted-foreground">{label}</span>
      <TerminalSelect
        value={value}
        onChange={onChange}
        ariaLabel={label}
        options={[{ value: ALL_FILTER, label: allLabel }, ...options]}
      />
    </div>
  );
}

function ImportCsvDialog({
  busy,
  onClose,
  onChoose,
}: {
  busy: boolean;
  onClose: () => void;
  onChoose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="fixed inset-0 z-30 flex items-start justify-center overflow-y-auto bg-background/80 p-4 backdrop-blur sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="csv-import-title"
      id="csv-import-dialog"
    >
      <div className="analytics-panel w-full max-w-2xl overflow-hidden rounded-xl border border-border/70 bg-card shadow-2xl">
        <div className="flex items-center justify-between border-b border-border/60 bg-secondary/25 px-5 py-4">
          <h2 id="csv-import-title" className="text-xs uppercase tracking-[0.16em] text-primary">
            {t("portfolio.csvFormatHelp")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.cancel")}
            className="h-8 w-8 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            ×
          </button>
        </div>
        <div className="space-y-3 p-4 text-sm text-muted-foreground">
          <p>
            <strong className="text-foreground">{t("portfolio.requiredColumns")}</strong> ticker,
            shares, price, portfolio.
          </p>
          <p>
            <strong className="text-foreground">{t("portfolio.optionalColumns")}</strong>{" "}
            transaction_date, asset_type, currency, notes.
          </p>
          <p>
            <strong className="text-foreground">{t("portfolio.tickers")}</strong> AAPL, AIR.PA,
            VOD.L, BTC-USD.
          </p>
          <pre className="overflow-x-auto rounded-lg border border-border/70 bg-background/70 p-4 text-xs">
            {`transaction_date,ticker,asset_type,currency,shares,price,portfolio
2024-01-15,AAPL,stock,USD,10,150.20,IBKR
2024-06-03,AAPL,stock,USD,5,185.40,IBKR
2024-03-10,AIR.PA,stock,EUR,5,128.40,Degiro`}
          </pre>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-lg border border-border/70 px-4 text-xs uppercase tracking-[0.12em] transition-colors hover:border-primary/60"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={onChoose}
              disabled={busy}
              className="h-10 rounded-lg bg-primary px-4 text-xs font-bold uppercase tracking-[0.12em] text-primary-foreground shadow-[0_10px_28px_-16px_var(--color-primary)] transition-all hover:-translate-y-0.5 hover:opacity-90 disabled:opacity-50"
            >
              {busy ? t("portfolio.importing") : t("portfolio.chooseCsv")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/_authenticated/portfolio/transactions")({
  beforeLoad: () => {
    throw redirect({ to: "/portfolio/activity", replace: true });
  },
});
