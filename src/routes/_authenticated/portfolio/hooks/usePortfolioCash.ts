import { useQuery } from "@tanstack/react-query";
import { listPortfolioCash } from "@/lib/portfolio/cash/api";
import { portfolioQueryKeys } from "@/lib/portfolio/queries";

export function usePortfolioCash(asOf?: string) {
  return useQuery({
    queryKey: asOf ? [...portfolioQueryKeys.cash, asOf] : portfolioQueryKeys.cash,
    queryFn: ({ signal }) => listPortfolioCash(signal, asOf),
  });
}
