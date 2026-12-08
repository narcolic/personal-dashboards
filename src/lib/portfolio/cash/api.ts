import { apiFetch } from "@/lib/api/client";

export type PortfolioCashBalance = {
  portfolioId: string | null;
  currency: string;
  availableAmount: number;
  externalFlow: number;
  realizedAdjustment?: number;
};

export function listPortfolioCash(signal?: AbortSignal, asOf?: string) {
  const query = asOf ? `?${new URLSearchParams({ asOf })}` : "";
  return apiFetch<PortfolioCashBalance[]>(`/api/portfolio/cash${query}`, { signal });
}

export function withdrawPortfolioCash(value: {
  portfolio_id: string | null;
  currency: string;
  amount: number;
  fee_amount?: number;
  reconcile_balance?: number;
  withdrawal_date: string;
  notes?: string | null;
}) {
  return apiFetch<{ id: string }>("/api/portfolio/cash/withdrawals", {
    method: "POST",
    body: JSON.stringify(value),
  });
}
