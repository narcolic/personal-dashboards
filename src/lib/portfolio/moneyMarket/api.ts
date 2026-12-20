import { apiFetch } from "@/lib/api/client";

export const plans = ["Standard", "Plus", "Premium", "Metal", "Ultra"] as const;
export type Plan = (typeof plans)[number];
export type FundEvent = {
  id: string;
  date: string;
  sequence: number;
  kind: "Deposit" | "Withdrawal" | "Reconcile";
  amount: number;
  cashAmount: number;
  pendingEarnings: number | null;
  previousBalance: number | null;
  adjustment: number | null;
  notes: string | null;
};
export type FundPosition = {
  id: string;
  portfolioId: string;
  portfolioName: string;
  currency: string;
  accountLabel: string;
  plan: Plan;
  openingDate: string;
  netApy: number | null;
  rateDate: string | null;
  estimatedRate: boolean;
  events: FundEvent[];
  valuation: {
    asOf: string;
    balance: number;
    investedBalance: number;
    netContributions: number;
    pendingEarnings: number;
    totalEarnings: number;
    monthlyEarnings: number | null;
    confirmedEarnings: number;
    accruedSinceConfirmation: number;
    lastConfirmation: string;
    estimatedSplit: boolean;
    carriedForwardDays: number;
    estimatedRateDays: number;
    missingRateDays: number;
    isIncomplete: boolean;
  };
};
const base = "/api/portfolio/money-market";
export const moneyMarketKey = ["money-market-funds"];
export function listFunds(signal?: AbortSignal) {
  return apiFetch<FundPosition[]>(base, { signal });
}
export function createFund(input: {
  id: string;
  portfolioId: string;
  currency: string;
  accountLabel: string;
  plan: Plan;
  date: string;
  netContributions: number;
  balance: number;
  pendingEarnings: number | null;
  netApy: number | null;
}) {
  return apiFetch<{ id: string }>(base, { method: "POST", body: JSON.stringify(input) });
}
export function mutateFund(id: string, operation: "events" | "plan" | "rate", body: object) {
  return apiFetch<FundPosition>(`${base}/${id}/${operation}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}
export function renameFund(id: string, accountLabel: string) {
  return apiFetch<{ accountLabel: string }>(`${base}/${id}/label`, {
    method: "POST",
    body: JSON.stringify({ accountLabel }),
  });
}
export function revalueFunds() {
  return apiFetch<{ observations: number; warnings: string[] }>(`${base}/revalue`, {
    method: "POST",
  });
}

export const moneyMarketQuoteKey = ["money-market-quotes"];
export type FundQuote = {
  currency: string;
  plan: Plan;
  netApy: number;
  rateDate: string;
  estimated: boolean;
};
export function quoteFunds(date: string, signal?: AbortSignal, retryFailed = false) {
  return apiFetch<{ quotes: FundQuote[]; warnings: string[] }>(
    `${base}/quotes?${new URLSearchParams({ date, retryFailed: String(retryFailed) })}`,
    {
      method: "POST",
      signal,
    },
  );
}
