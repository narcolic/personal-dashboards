import { useMemo, useSyncExternalStore } from "react";

const STORAGE_KEY = "portfolio-hidden-from-scope-v1";
const CHANGE_EVENT = "portfolio-scope-visibility-changed";

function readStorage() {
  return window.localStorage.getItem(STORAGE_KEY) ?? "[]";
}

function readHiddenIds(raw: string): Set<string> {
  try {
    const ids: unknown = JSON.parse(raw);
    if (Array.isArray(ids)) return new Set(ids.filter((id) => typeof id === "string"));
  } catch {
    // Reset malformed preferences to the default.
  }
  return new Set();
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

export function setPortfolioScopeVisibility(portfolioId: string, visible: boolean) {
  const hidden = readHiddenIds(readStorage());
  if (visible) hidden.delete(portfolioId);
  else hidden.add(portfolioId);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...hidden]));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useHiddenPortfolioIds() {
  const raw = useSyncExternalStore(subscribe, readStorage, () => "[]");
  return useMemo(() => readHiddenIds(raw), [raw]);
}
