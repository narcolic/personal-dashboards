import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateRealizedPnl,
  calculateRealizedPnlBreakdown,
} from "../src/lib/portfolio/realized.ts";
import type { TransactionRow } from "../src/lib/portfolio/types.ts";

function trade(
  id: string,
  action: "buy" | "sell",
  shares: number,
  price: number,
  date: string,
  created: string,
  fee = 0,
): TransactionRow {
  return {
    id,
    action,
    shares,
    price,
    transaction_date: date,
    created_at: created,
    security_listing_id: "listing",
    portfolio_id: "portfolio",
    currency: "USD",
    fee_amount: fee,
    cash_used: 0,
    settles_to_cash: action === "sell",
    ticker: "ABC",
    name: null,
    asset_type: "stock",
    market: null,
    notes: null,
    security: {} as NonNullable<TransactionRow["security"]>,
  };
}

const identity = (amount: number) => amount;

test("later same-day cash-funded buy leaves earlier realized gain unchanged", () => {
  const initial = trade("3", "buy", 10, 100, "2026-01-01", "2026-01-01T09:00:00Z");
  const sale = trade("2", "sell", 5, 120, "2026-02-01", "2026-02-01T10:00:00Z");
  const later = {
    ...trade("1", "buy", 5, 200, "2026-02-01", "2026-02-01T11:00:00Z"),
    cash_used: 600,
  };
  assert.equal(calculateRealizedPnl([sale, initial], "__all__", identity), 100);
  assert.equal(calculateRealizedPnl([later, sale, initial], "__all__", identity), 100);
  const close = trade("4", "sell", 10, 150, "2026-02-02", "2026-02-02T10:00:00Z");
  assert.equal(calculateRealizedPnl([close, later, sale, initial], "__all__", identity), 100);
});

test("same-day gains and losses exclude fees in recorded sequence", () => {
  const initial = trade("3", "buy", 10, 100, "2026-01-01", "2026-01-01T09:00:00Z", 10);
  const gain = trade("2", "sell", 5, 120, "2026-02-01", "2026-02-01T10:00:00Z", 5);
  const loss = trade("1", "sell", 5, 80, "2026-02-01", "2026-02-01T11:00:00Z", 5);
  assert.equal(calculateRealizedPnl([loss, initial, gain], "__all__", identity), 0);
});

test("breakdown includes closed holdings when gains and losses cancel", () => {
  const buy = trade("1", "buy", 10, 100, "2026-01-01", "2026-01-01T10:00:00Z");
  const sell = trade("2", "sell", 10, 120, "2026-02-01", "2026-02-01T10:00:00Z");
  const otherBuy = {
    ...buy,
    id: "3",
    security_listing_id: "other",
    ticker: "DEF",
    currency: "EUR",
    portfolio_id: null,
  };
  const otherSell = {
    ...otherBuy,
    id: "4",
    action: "sell" as const,
    price: 90,
    transaction_date: sell.transaction_date,
  };
  const rows = [sell, otherSell, buy, otherBuy];
  const convert = (amount: number, currency: string) => (currency === "EUR" ? amount * 2 : amount);

  const breakdown = calculateRealizedPnlBreakdown(rows, "__all__", convert);
  assert.equal(breakdown.total, 0);
  assert.deepEqual(
    breakdown.holdings.map(({ ticker, pnl }) => ({ ticker, pnl })),
    [
      { ticker: "ABC", pnl: 200 },
      { ticker: "DEF", pnl: -200 },
    ],
  );
  assert.equal(calculateRealizedPnlBreakdown(rows, "portfolio", convert).total, 200);
  assert.equal(calculateRealizedPnlBreakdown(rows, "__unassigned__", convert).total, -200);
});

test("breakdown combines sales of one listing across portfolios with independent cost bases", () => {
  const buy = trade("1", "buy", 10, 100, "2026-01-01", "2026-01-01T10:00:00Z");
  const sell = trade("2", "sell", 5, 120, "2026-02-01", "2026-02-01T10:00:00Z");
  const otherBuy = { ...buy, id: "3", portfolio_id: "other", price: 130 };
  const otherSell = { ...sell, id: "4", portfolio_id: "other" };
  const breakdown = calculateRealizedPnlBreakdown(
    [otherSell, buy, otherBuy, sell],
    "__all__",
    identity,
  );
  assert.equal(breakdown.total, 50);
  assert.deepEqual(breakdown.holdings, [
    { listingId: "listing", ticker: "ABC", market: null, pnl: 50 },
  ]);
});
