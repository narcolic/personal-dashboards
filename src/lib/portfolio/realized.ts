import type { TransactionRow } from "./types";

export type RealizedHolding = {
  listingId: string;
  ticker: string;
  market: string | null;
  pnl: number;
};

export function calculateRealizedPnl(
  transactions: TransactionRow[],
  selectedPortfolioId: string,
  convert: (amount: number, from: string) => number,
) {
  return calculateRealizedPnlBreakdown(transactions, selectedPortfolioId, convert).total;
}

export function calculateRealizedPnlBreakdown(
  transactions: TransactionRow[],
  selectedPortfolioId: string,
  convert: (amount: number, from: string) => number,
) {
  const states = new Map<string, { quantity: number; basis: number }>();
  const holdings = new Map<string, RealizedHolding>();
  let realized = 0;
  const rows = transactions
    .filter(
      (row) =>
        (selectedPortfolioId === "__all__" ||
          (selectedPortfolioId === "__unassigned__"
            ? row.portfolio_id === null
            : row.portfolio_id === selectedPortfolioId)) &&
        (row.action === "buy" || row.action === "sell"),
    )
    .slice()
    .sort((left, right) => {
      const date = left.transaction_date.localeCompare(right.transaction_date);
      if (date) return date;
      const created =
        (left.created_at ? Date.parse(left.created_at) : 0) -
        (right.created_at ? Date.parse(right.created_at) : 0);
      return created || left.id.localeCompare(right.id);
    });
  for (const row of rows) {
    const key = `${row.security_listing_id}|${row.portfolio_id ?? ""}|${row.currency}`;
    const state = states.get(key) ?? { quantity: 0, basis: 0 };
    if (row.action === "buy") {
      state.quantity += Number(row.shares);
      state.basis += Number(row.shares) * Number(row.price);
    } else {
      const average = state.quantity ? state.basis / state.quantity : 0;
      const disposed = average * Number(row.shares);
      const pnl = convert(Number(row.shares) * Number(row.price) - disposed, row.currency);
      realized += pnl;
      const holding = holdings.get(row.security_listing_id) ?? {
        listingId: row.security_listing_id,
        ticker: row.ticker,
        market: row.market,
        pnl: 0,
      };
      holding.pnl += pnl;
      holdings.set(row.security_listing_id, holding);
      state.quantity -= Number(row.shares);
      state.basis -= disposed;
      if (state.quantity === 0) state.basis = 0;
    }
    states.set(key, state);
  }
  return {
    total: realized,
    holdings: [...holdings.values()].sort(
      (left, right) =>
        Math.abs(right.pnl) - Math.abs(left.pnl) || left.ticker.localeCompare(right.ticker),
    ),
  };
}
