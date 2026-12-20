import assert from "node:assert/strict";
import test from "node:test";
import {
  countFundTransactions,
  fundEarningsPct,
} from "../src/lib/portfolio/moneyMarket/metrics.ts";

test("fund profit percentage uses lifetime earnings and net contributions", () => {
  assert.equal(fundEarningsPct({ totalEarnings: 250, netContributions: 10000 }), 2.5);
  assert.equal(fundEarningsPct({ totalEarnings: -100, netContributions: 10000 }), -1);
  assert.equal(fundEarningsPct({ totalEarnings: 0, netContributions: 10000 }), 0);
  assert.equal(fundEarningsPct({ totalEarnings: 250, netContributions: 12500 }), 2);
});

test("return percentage is unavailable when all contributed capital has been withdrawn", () => {
  assert.equal(fundEarningsPct({ totalEarnings: 100, netContributions: 0 }), null);
  assert.equal(fundEarningsPct({ totalEarnings: 100, netContributions: -50 }), null);
});

test("fund transaction count includes deposits and withdrawals and excludes balance corrections", () => {
  assert.equal(countFundTransactions([]), 0);
  assert.equal(countFundTransactions([{ kind: "Deposit" }, { kind: "Reconcile" }]), 1);
  assert.equal(
    countFundTransactions([
      { kind: "Deposit" },
      { kind: "Reconcile" },
      { kind: "Withdrawal" },
      { kind: "Deposit" },
    ]),
    3,
  );
});
