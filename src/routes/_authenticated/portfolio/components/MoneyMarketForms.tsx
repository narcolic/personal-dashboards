import { useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { TerminalSelect } from "@/components/ui/TerminalSelect";
import { fmtCurrency } from "@/lib/portfolio/formatters";
import { calendarDate } from "@/lib/portfolio/holdings/dailyChange";
import {
  createFund,
  listFunds,
  moneyMarketKey,
  mutateFund,
  renameFund,
  plans,
  moneyMarketQuoteKey,
  quoteFunds,
  type FundPosition,
  type Plan,
} from "@/lib/portfolio/moneyMarket/api";

const control =
  "h-10 w-full rounded-lg border border-border bg-background/60 px-3 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary";
export const button =
  "rounded-md border border-border px-3 py-2 text-sm font-medium hover:border-primary hover:text-primary disabled:opacity-50";
export const primary =
  "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50";
function today() {
  return calendarDate(new Date());
}
function optional(value: string) {
  return value.trim() === "" ? null : Number(value);
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="min-w-0 space-y-1.5 text-sm">
      <span className="block text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
function NumberInput({
  value,
  onChange,
  required = false,
  min = 0,
  placeholder,
  max = 1000000000,
}: {
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  min?: number;
  placeholder?: string;
  max?: number;
}) {
  return (
    <input
      className={control}
      type="number"
      step="0.0001"
      min={min}
      max={max}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      required={required}
    />
  );
}
export function CreateForm({
  portfolios,
  onDone,
  onCancel,
  defaultPortfolioId,
  onBusyChange,
}: {
  portfolios: { id: string; name: string }[];
  defaultPortfolioId?: string | null;
  onBusyChange?: (busy: boolean) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [selectedPortfolio, setPortfolio] = useState(defaultPortfolioId ?? "");
  const portfolio = selectedPortfolio || (portfolios.length === 1 ? portfolios[0].id : "");
  const [currency, setCurrency] = useState("USD");
  const [plan, setPlan] = useState<Plan>("Premium");
  const [label, setLabel] = useState("Personal");
  const [date, setDate] = useState(today);
  const [capital, setCapital] = useState("");
  const [balance, setBalance] = useState("");
  const [pending, setPending] = useState("");
  const [apy, setApy] = useState("");
  const quoteQ = useQuery({
    queryKey: [...moneyMarketQuoteKey, date],
    queryFn: ({ signal }) => quoteFunds(date, signal),
    enabled: Boolean(date) && date <= today(),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const quote = quoteQ.data?.quotes.find((q) => q.currency === currency && q.plan === plan);
  const retryM = useMutation({
    mutationFn: (quoteDate: string) => quoteFunds(quoteDate, undefined, true),
    onSuccess: (data, quoteDate) => {
      client.setQueryData([...moneyMarketQuoteKey, quoteDate], data);
      void client.invalidateQueries({ queryKey: moneyMarketKey });
    },
  });
  const refreshingRate = quoteQ.isFetching || retryM.isPending;
  const rateError = retryM.variables === date && retryM.isError ? retryM.error : quoteQ.error;
  const rateWarnings = quoteQ.data?.warnings ?? [];
  const hasRateIssue = !!rateError || rateWarnings.length > 0;
  const mutation = useMutation({
    mutationFn: createFund,
    onMutate: () => {
      onBusyChange?.(true);
    },
    onSettled: () => {
      onBusyChange?.(false);
    },
    onSuccess: onDone,
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (mutation.isPending || !portfolio || !balance.trim() || (refreshingRate && !apy.trim()))
      return;
    mutation.mutate({
      id,
      portfolioId: portfolio,
      currency,
      accountLabel: label.trim() || "Personal",
      plan,
      date,
      netContributions: optional(capital) ?? Number(balance),
      balance: Number(balance),
      pendingEarnings: optional(pending),
      netApy: optional(apy),
    });
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={t("mmf.portfolio")}>
          <TerminalSelect
            ariaLabel={t("mmf.portfolio")}
            value={portfolio}
            options={portfolios.map((p) => ({ value: p.id, label: p.name }))}
            onChange={setPortfolio}
            placeholder={t("mmf.selectPortfolio")}
          />
        </Field>
        <Field label={t("mmf.account")}>
          <input
            className={control}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={100}
          />
        </Field>
        <Field label={t("mmf.currency")}>
          <TerminalSelect
            ariaLabel={t("mmf.currency")}
            value={currency}
            onChange={(c) => {
              setCurrency(c);
              setApy("");
            }}
            options={["USD", "EUR", "GBP"].map((c) => ({ value: c, label: c }))}
          />
        </Field>
        <Field label={t("mmf.plan")}>
          <TerminalSelect
            ariaLabel={t("mmf.plan")}
            value={plan}
            onChange={(p) => {
              setPlan(p as Plan);
              setApy("");
            }}
            options={plans.map((p) => ({ value: p, label: p }))}
          />
        </Field>
        <Field label={t("mmf.openingDate")}>
          <input
            className={control}
            type="date"
            value={date}
            max={today()}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </Field>
        <Field label={t("mmf.actualBalance")}>
          <NumberInput value={balance} onChange={setBalance} required />
        </Field>
        <Field label={t("mmf.netApy")}>
          <div className="flex items-center gap-2">
            <div
              aria-live="polite"
              className={`${control} flex min-w-0 flex-1 items-center font-semibold tabular-nums text-primary`}
            >
              {refreshingRate
                ? t("mmf.fetchingRate")
                : apy.trim()
                  ? `${apy}% (${t("mmf.manual")})`
                  : quote
                    ? `${quote.netApy.toFixed(2)}%`
                    : t("mmf.rateUnavailable")}
            </div>
            <button
              type="button"
              className={`${button} h-10 shrink-0`}
              aria-label={t("mmf.retryRate")}
              disabled={refreshingRate || !date || date > today()}
              onClick={() => retryM.mutate(date)}
            >
              {t("mmf.refreshRate")}
            </button>
          </div>
          {!refreshingRate && quote && !apy.trim() && (
            <p className="text-xs text-muted-foreground">
              {quote.rateDate} · {t("mmf.calculatedRate")}
            </p>
          )}
          {!refreshingRate && hasRateIssue && (
            <details className="text-xs text-amber-500">
              <summary className="cursor-pointer">{t("mmf.rateRefreshFailed")}</summary>
              {rateError && (
                <p role="alert" className="mt-1 break-words">
                  {rateError.message}
                </p>
              )}
              {rateWarnings.map((warning) => (
                <p key={warning} className="mt-1 break-words">
                  {warning}
                </p>
              ))}
            </details>
          )}
          {!refreshingRate && !quote && !apy.trim() && !hasRateIssue && (
            <p className="text-xs text-muted-foreground">{t("mmf.rateFallback")}</p>
          )}
          {!refreshingRate &&
            retryM.isSuccess &&
            retryM.variables === date &&
            !hasRateIssue &&
            quote && (
              <p role="status" className="text-xs text-muted-foreground">
                {t("mmf.rateRefreshed")}
              </p>
            )}
        </Field>
      </div>
      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-sm font-medium">{t("mmf.advanced")}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <Field label={t("mmf.contributions")}>
            <NumberInput
              value={capital}
              onChange={setCapital}
              placeholder={balance || t("mmf.sameAsBalance")}
              min={-1000000000}
            />
          </Field>
          <Field label={t("mmf.pendingOptional")}>
            <NumberInput value={pending} onChange={setPending} max={Number(balance || 0)} />
          </Field>
          <Field label={t("mmf.manualOverride")}>
            <NumberInput value={apy} onChange={setApy} min={-100} max={100} />
          </Field>
        </div>
      </details>
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} disabled={mutation.isPending} onClick={onCancel}>
          {t("mmf.cancel")}
        </button>
        <button
          className={primary}
          disabled={mutation.isPending || !portfolio || (refreshingRate && !apy.trim())}
        >
          {t("mmf.save")}
        </button>
      </div>
    </form>
  );
}
export type Action = "Deposit" | "Withdrawal" | "Reconcile" | "Plan" | "Rate";

export function AccountLabelForm({
  fund,
  onDone,
  onCancel,
}: {
  fund: FundPosition;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState(fund.accountLabel);
  const trimmedLabel = label.trim();
  const mutation = useMutation({
    mutationFn: () => renameFund(fund.id, trimmedLabel),
    onSuccess: onDone,
  });
  const canSave =
    !mutation.isPending && trimmedLabel.length > 0 && trimmedLabel !== fund.accountLabel;

  return (
    <form
      className="space-y-3 rounded-lg border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) mutation.mutate();
      }}
    >
      <Field label={t("mmf.account")}>
        <input
          className={control}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          maxLength={100}
          required
          disabled={mutation.isPending}
        />
      </Field>
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} disabled={mutation.isPending} onClick={onCancel}>
          {t("mmf.cancel")}
        </button>
        <button className={primary} disabled={!canSave}>
          {t("mmf.save")}
        </button>
      </div>
    </form>
  );
}

export function ActionForm({
  fund,
  action,
  onDone,
  onCancel,
  onBusyChange,
}: {
  fund: FundPosition;
  onBusyChange?: (busy: boolean) => void;
  action: Action;
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [requestId] = useState(() => crypto.randomUUID());
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState(
    action === "Reconcile" ? fund.valuation.balance.toFixed(2) : "",
  );
  const [pending, setPending] = useState("");
  const [plan, setPlan] = useState<Plan>(fund.plan);
  const [notes, setNotes] = useState("");
  const [movement, setMovement] = useState("external");
  const isSettlement = action !== "Plan" && action !== "Rate";
  const invalidSettlementDate = isSettlement && date <= fund.openingDate;
  const mutation = useMutation({
    mutationFn: () =>
      action === "Plan"
        ? mutateFund(fund.id, "plan", { date, plan })
        : action === "Rate"
          ? mutateFund(fund.id, "rate", { date, netApy: Number(amount) })
          : mutateFund(fund.id, "events", {
              requestId,
              date,
              kind: action,
              amount: Number(amount),
              cashAmount:
                movement === "cash" && (action === "Deposit" || action === "Withdrawal")
                  ? Number(amount)
                  : 0,
              pendingEarnings: optional(pending),
              notes,
            }),
    onMutate: () => {
      onBusyChange?.(true);
    },
    onSettled: () => {
      onBusyChange?.(false);
    },
    onSuccess: onDone,
  });
  return (
    <form
      className="rounded-lg border border-border p-3 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!mutation.isPending && !invalidSettlementDate) mutation.mutate();
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label={t("mmf.date")}>
          <input
            type="date"
            className={control}
            value={date}
            max={today()}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </Field>
        {action === "Plan" ? (
          <Field label={t("mmf.plan")}>
            <TerminalSelect
              ariaLabel={t("mmf.plan")}
              value={plan}
              onChange={(p) => setPlan(p as Plan)}
              options={plans.map((p) => ({ value: p, label: p }))}
            />
          </Field>
        ) : (
          <Field
            label={t(
              action === "Reconcile"
                ? "mmf.actualBalance"
                : action === "Rate"
                  ? "mmf.netApy"
                  : "mmf.amount",
            )}
          >
            <NumberInput
              value={amount}
              onChange={setAmount}
              required
              min={action === "Rate" ? -100 : 0}
              max={action === "Rate" ? 100 : 1000000000}
            />
          </Field>
        )}
        {(action === "Withdrawal" || action === "Reconcile") && (
          <Field label={t("mmf.pendingOptional")}>
            <NumberInput value={pending} onChange={setPending} />
          </Field>
        )}
        {action !== "Plan" && action !== "Rate" && (
          <Field label={t("mmf.notes")}>
            <input
              className={control}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={500}
            />
          </Field>
        )}
      </div>
      {invalidSettlementDate && (
        <p className="text-xs text-amber-500">
          {t("mmf.settlementAfterOpening", { date: fund.openingDate })}
        </p>
      )}
      {action === "Reconcile" && date === fund.valuation.asOf && (
        <p className="text-sm">
          {t("mmf.adjustment")}:{" "}
          {fmtCurrency(Number(amount) - fund.valuation.balance, fund.currency)}
        </p>
      )}
      {(action === "Deposit" || action === "Withdrawal") && (
        <Field label={t("mmf.movement")}>
          <TerminalSelect
            ariaLabel={t("mmf.movement")}
            value={movement}
            onChange={setMovement}
            options={[
              { value: "external", label: t("mmf.external") },
              { value: "cash", label: t("mmf.portfolioCash") },
            ]}
          />
        </Field>
      )}
      {mutation.isError && (
        <p role="alert" className="text-sm text-destructive">
          {mutation.error.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={button} disabled={mutation.isPending} onClick={onCancel}>
          {t("mmf.cancel")}
        </button>
        <button className={primary} disabled={mutation.isPending || invalidSettlementDate}>
          {t("mmf.save")}
        </button>
      </div>
    </form>
  );
}

export function MoneyMarketActivityForm({
  portfolios,
  defaultPortfolioId,
  onDone,
  onCancel,
  onBusyChange,
}: {
  portfolios: { id: string; name: string }[];
  defaultPortfolioId?: string | null;
  onDone: () => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<"Open" | "Deposit" | "Withdrawal">("Open");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const fundsQ = useQuery({
    queryKey: moneyMarketKey,
    queryFn: ({ signal }) => listFunds(signal),
    enabled: action !== "Open",
  });
  const fund = fundsQ.data?.find((f) => f.id === selected);
  const changeBusy = (value: boolean) => {
    setBusy(value);
    onBusyChange(value);
  };
  return (
    <div className="space-y-4">
      <Field label={t("portfolio.action")}>
        <TerminalSelect
          ariaLabel={t("portfolio.action")}
          value={action}
          disabled={busy}
          onChange={(a) => {
            setAction(a as typeof action);
            setSelected("");
          }}
          options={[
            { value: "Open", label: t("mmf.openFund") },
            { value: "Deposit", label: t("mmf.action.Deposit") },
            { value: "Withdrawal", label: t("mmf.action.Withdrawal") },
          ]}
        />
      </Field>
      {action === "Open" ? (
        <CreateForm
          portfolios={portfolios}
          defaultPortfolioId={defaultPortfolioId}
          onDone={onDone}
          onCancel={onCancel}
          onBusyChange={changeBusy}
        />
      ) : (
        <>
          <Field label={t("mmf.selectFund")}>
            <TerminalSelect
              ariaLabel={t("mmf.selectFund")}
              value={selected}
              onChange={setSelected}
              disabled={busy || fundsQ.isLoading}
              placeholder={t("mmf.selectFund")}
              options={(fundsQ.data ?? []).map((f) => ({
                value: f.id,
                label: `${f.portfolioName} · ${f.currency} · ${f.plan}${f.accountLabel === "Personal" ? "" : ` · ${f.accountLabel}`}`,
              }))}
            />
          </Field>
          {fundsQ.isLoading && <p>{t("mmf.loading")}</p>}
          {fundsQ.isError && (
            <p role="alert" className="text-destructive">
              {fundsQ.error.message}
            </p>
          )}
          {fundsQ.data?.length === 0 && <p className="text-muted-foreground">{t("mmf.empty")}</p>}
          {fund && (
            <ActionForm
              key={`${fund.id}-${action}`}
              fund={fund}
              action={action}
              onDone={onDone}
              onCancel={onCancel}
              onBusyChange={changeBusy}
            />
          )}
          {!fund && (
            <div className="flex justify-end">
              <button type="button" className={button} onClick={onCancel}>
                {t("mmf.cancel")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
