import { listFunds, moneyMarketKey } from "@/lib/portfolio/moneyMarket/api";
import { countFundTransactions } from "@/lib/portfolio/moneyMarket/metrics";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { apiFetch } from "@/lib/api/client";
import type { Enriched, HoldingRow } from "@/lib/portfolio/types";
import { portfolioHoldingsQueryOptions } from "@/lib/portfolio/queries";
import { usePortfolioData } from "@/routes/_authenticated/portfolio/hooks/usePortfolioData";
import { useQuotes } from "@/routes/_authenticated/portfolio/hooks/useQuotes";
import { useTransactionsFilters } from "@/routes/_authenticated/portfolio/hooks/useTransactionsFilters";
import { usePortfolioCash } from "@/routes/_authenticated/portfolio/hooks/usePortfolioCash";

export type RowWithNative = Enriched & { _nativeCurrency: string };

const EMPTY_HOLDINGS: HoldingRow[] = [];

export function usePortfolioHoldingsView() {
  const { t } = useTranslation();
  const { txQ, portfoliosQ, transactions } = usePortfolioData();
  const holdingsQ = useQuery(portfolioHoldingsQueryOptions());
  const cashQ = usePortfolioCash();
  const fundsQ = useQuery({
    queryKey: moneyMarketKey,
    queryFn: ({ signal }) => listFunds(signal),
  });
  const positions = holdingsQ.data ?? EMPTY_HOLDINGS;
  const { quotesQ, enrichedRows } = useQuotes(positions, {
    staleTime: 60_000,
    gcTime: 30 * 60_000,
    retry: 1,
  });

  const transactionCurrencies = useMemo(() => {
    const currencies = new Set<string>();
    for (const position of positions) {
      const currency = (position.currency || "").toUpperCase();
      if (currency) currencies.add(currency);
    }
    for (const row of enrichedRows) {
      const native = row.quote?.currency?.toUpperCase();
      if (native) currencies.add(native);
    }
    for (const fund of fundsQ.data ?? []) currencies.add(fund.currency);
    for (const balance of cashQ.data ?? []) {
      const currency = balance.currency.toUpperCase();
      if (currency) currencies.add(currency);
    }
    for (const transaction of transactions) {
      if (transaction.action === "sell") currencies.add(transaction.currency.toUpperCase());
    }
    return currencies.size ? [...currencies].sort() : ["USD"];
  }, [cashQ.data, enrichedRows, fundsQ.data, positions, transactions]);

  const fxWanted = useMemo(
    () => Array.from(new Set(["USD", "EUR", ...transactionCurrencies])).sort(),
    [transactionCurrencies],
  );

  const fxQ = useQuery({
    queryKey: ["fx-rates", fxWanted.join(",")],
    queryFn: async () => {
      const wanted = Array.from(new Set(fxWanted.map((currency) => currency.toUpperCase())));
      const toUsdPerUnit = (allRates: Record<string, number>) => {
        const rates: Record<string, number> = { USD: 1 };
        for (const currency of wanted) {
          if (currency === "USD") continue;
          const usdToCurrency = Number(allRates[currency]);
          if (Number.isFinite(usdToCurrency) && usdToCurrency > 0) {
            rates[currency] = 1 / usdToCurrency;
          }
        }
        return rates;
      };

      try {
        const data = await apiFetch<{ rates?: Record<string, number> }>(
          "/api/portfolio/fx-rates?from=USD",
        );
        if (data.rates) return { rates: toUsdPerUnit(data.rates), fallback: false };
      } catch (error) {
        void error;
      }

      return { rates: { USD: 1, EUR: 1 }, fallback: true };
    },
    staleTime: 10 * 60_000,
    gcTime: 24 * 60 * 60_000,
  });

  const rates = useMemo<Record<string, number>>(() => fxQ.data?.rates ?? { USD: 1 }, [fxQ.data]);

  const allRows = useMemo<RowWithNative[]>(
    () => [
      ...enrichedRows.map((row) => ({
        ...row,
        _nativeCurrency: (row.quote?.currency ?? row.currency ?? "USD").toUpperCase(),
      })),
      ...(fundsQ.data ?? []).map(
        (fund): RowWithNative => ({
          id: fund.id,
          ticker: `MMF:${fund.id}`,
          name: `Revolut ${fund.plan}`,
          asset_type: "money_market",
          market: null,
          currency: fund.currency,
          _nativeCurrency: fund.currency,
          shares: 0,
          avg_cost: 0,
          notes: null,
          portfolio_id: fund.portfolioId,
          tx_count: countFundTransactions(fund.events),
          first_date: fund.openingDate,
          last_date: fund.events.at(-1)?.date ?? fund.openingDate,
          security_listing_id: "",
          security: null,
          moneyMarket: fund,
          price: 0,
          prevClose: 0,
          dayChange: 0,
          dayChangePct: 0,
          marketValue: fund.valuation.balance,
          costBasis: fund.valuation.balance,
          unrealized: 0,
          unrealizedPct: 0,
        }),
      ),
    ],
    [enrichedRows, fundsQ.data],
  );

  const {
    selected,
    setSelected,
    display,
    setDisplay,
    rows,
    displayCurrencies,
    allId,
    unassignedId,
  } = useTransactionsFilters({ allRows, transactionCurrencies });

  const convertTo = useMemo(() => {
    return (amount: number, from: string, to: string) => {
      const source = (from || "USD").toUpperCase();
      const target = (to || "USD").toUpperCase();
      const fromRate = rates[source] ?? 1;
      const toRate = rates[target] ?? 1;
      if (!fromRate || !toRate) return amount;
      return (amount * fromRate) / toRate;
    };
  }, [rates]);

  const convert = useMemo(() => {
    return (amount: number, from: string) => {
      return convertTo(amount, from, display);
    };
  }, [convertTo, display]);

  const portfolioMap = useMemo(
    () => new Map((portfoliosQ.data ?? []).map((portfolio) => [portfolio.id, portfolio.name])),
    [portfoliosQ.data],
  );

  const portfolioTabs = useMemo(
    () => [
      { id: allId, label: t("portfolio.all") },
      ...Array.from(
        new Map(
          [
            ...allRows.map((row) => row.portfolio_id),
            ...(cashQ.data ?? []).map((row) => row.portfolioId),
          ].map((portfolioId) => [
            portfolioId ?? unassignedId,
            portfolioId ? (portfolioMap.get(portfolioId) ?? "-") : t("portfolio.unassigned"),
          ]),
        ),
        ([id, label]) => ({ id, label: label.toUpperCase() }),
      ),
    ],
    [allId, allRows, cashQ.data, portfolioMap, t, unassignedId],
  );

  const scoped = (portfolioId: string | null) =>
    selected === allId || (portfolioId ?? unassignedId) === selected;
  const requiredCurrencies = [
    ...rows.map((row) => row._nativeCurrency),
    ...(cashQ.data ?? []).filter((row) => scoped(row.portfolioId)).map((row) => row.currency),
    ...transactions
      .filter((row) => scoped(row.portfolio_id) && row.action === "sell")
      .map((row) => row.currency),
  ];
  const hasMoneyMarket = rows.some((row) => row.moneyMarket);
  const mmfFxIncompleteFor = (target: string) =>
    hasMoneyMarket &&
    requiredCurrencies.some((raw) => {
      const source = raw.toUpperCase();
      const to = target.toUpperCase();
      return source !== to && (fxQ.data?.fallback || !rates[source] || !rates[to]);
    });

  return {
    txQ,
    holdingsQ,
    quotesQ,
    cashQ,
    fundsQ,
    mmfFxIncomplete: mmfFxIncompleteFor(display),
    mmfFxIncompleteFor,
    mmfFxLoading: hasMoneyMarket && fxQ.isLoading,
    transactions,
    portfolios: portfoliosQ.data ?? [],
    allRows,
    rows,
    display,
    setDisplay,
    displayCurrencies,
    selected,
    setSelected,
    portfolioTabs,
    portfolioMap,
    convert,
    convertTo,
  };
}
