import type { FundEvent, FundPosition } from "./api";

export function fundEarningsPct(
  valuation: Pick<FundPosition["valuation"], "totalEarnings" | "netContributions">,
): number | null {
  return valuation.netContributions > 0
    ? (valuation.totalEarnings / valuation.netContributions) * 100
    : null;
}

export function countFundTransactions(events: readonly Pick<FundEvent, "kind">[]): number {
  return events.filter((event) => event.kind === "Deposit" || event.kind === "Withdrawal").length;
}
