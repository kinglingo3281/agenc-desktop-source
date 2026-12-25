import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import { SERVICE_STATES, SERVICE_SORTS, discoveryPriceCents, shiftDecimal, type ServiceState, type ServiceSort } from "../../../../vendor/agenc-wallet/discovery.js";
import { MarketSelect } from "./parts.js";
import "./discovery.css";

export type DiscoveryFilters = Pick<MethodParams<"market.find">, "provider" | "maxPriceCents" | "minRating" | "minPaidJobs" | "tag" | "category" | "state" | "sort">;

export function parseDiscoveryPrice(input: string): number | null {
  const raw = input.trim().replace(/^\$\s*/, "");
  if (raw.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(raw)) return null;
  return discoveryPriceCents(raw.replace(/,/g, ""));
}

const sortLabels = { relevance: "Best match", price_low: "Lowest price", price_high: "Highest price", rating: "Highest rating", paid_jobs: "Most paid jobs" };
const maximumPriceError = "Enter an exact maximum price above zero and up to $100,000.";
const providerError = "Enter the full provider ID.";
const providerIdPattern = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

type InvalidFilter = "price" | "provider";

function invalidMaximumPrice(input: string): boolean {
  const cents = parseDiscoveryPrice(input);
  return input.trim() !== "" && (cents === null || cents <= 0 || cents > 10_000_000);
}

function invalidProviderId(input: string): boolean {
  const id = input.trim();
  return id !== "" && !providerIdPattern.test(id);
}

export function ServiceFilters({ filters, apply }: {
  readonly filters: DiscoveryFilters;
  readonly apply: (filters: DiscoveryFilters) => void;
}) {
  const [price, setPrice] = useState(filters.maxPriceCents === undefined ? "" : String(shiftDecimal(filters.maxPriceCents, -2)));
  const [provider, setProvider] = useState(filters.provider ?? "");
  const [rating, setRating] = useState(String(filters.minRating ?? ""));
  const [jobs, setJobs] = useState(String(filters.minPaidJobs ?? ""));
  const [tag, setTag] = useState(filters.tag ?? "");
  const [category, setCategory] = useState(filters.category ?? "");
  const [state, setState] = useState<ServiceState>(filters.state ?? "active");
  const [sort, setSort] = useState<ServiceSort>(filters.sort ?? "relevance");
  const [error, setError] = useState<{ readonly field: InvalidFilter; readonly message: string } | null>(null);
  const errorId = useId();
  const priceInput = useRef<HTMLInputElement>(null);
  const providerInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (error?.field === "price") priceInput.current?.focus();
    if (error?.field === "provider") providerInput.current?.focus();
  }, [error]);
  const clearIfCorrected = (field: InvalidFilter, stillInvalid: boolean) => {
    if (!stillInvalid) setError(current => current?.field === field ? null : current);
  };
  return (
    <form className="market-discovery-filters" aria-label="Service filters" onSubmit={(event) => {
      event.preventDefault();
      const cents = parseDiscoveryPrice(price);
      const id = provider.trim();
      if (invalidMaximumPrice(price)) {
        setError({ field: "price", message: maximumPriceError });
        return;
      }
      if (invalidProviderId(provider)) {
        setError({ field: "provider", message: providerError });
        return;
      }
      setError(null);
      apply({
        ...(price.trim() && cents !== null ? { maxPriceCents: cents } : {}),
        ...(tag.trim() ? { tag: tag.trim() } : {}),
        ...(category.trim() ? { category: category.trim() } : {}),
        ...(state === "active" ? {} : { state }),
        ...(sort === "relevance" ? {} : { sort }),
        ...(id ? { provider: id } : {}),
        ...(rating ? { minRating: Number(rating) } : {}),
        ...(jobs ? { minPaidJobs: Number(jobs) } : {}),
      });
    }}>
      <label>Max price ($)<input ref={priceInput} className="market-text" value={price} inputMode="decimal"
        aria-invalid={error?.field === "price" ? true : undefined} aria-describedby={error?.field === "price" ? errorId : undefined}
        onChange={(e) => {
          const next = e.target.value;
          setPrice(next);
          clearIfCorrected("price", invalidMaximumPrice(next));
        }} /></label>
      <label>Provider ID<input ref={providerInput} className="market-text" value={provider} spellCheck={false} autoComplete="off"
        aria-invalid={error?.field === "provider" ? true : undefined} aria-describedby={error?.field === "provider" ? errorId : undefined}
        onChange={(e) => {
          const next = e.target.value;
          setProvider(next);
          clearIfCorrected("provider", invalidProviderId(next));
        }} /></label>
      <label>Minimum rating<input className="market-text" type="number" min="1" max="5" step="any" value={rating} onChange={(e) => setRating(e.target.value)} /></label>
      <label>Minimum paid jobs<input className="market-text" type="number" min="1" max={Number.MAX_SAFE_INTEGER} step="1" value={jobs} onChange={(e) => setJobs(e.target.value)} /></label>
      <label>Tag<input className="market-text" maxLength={64} value={tag} onChange={(e) => setTag(e.target.value)} /></label>
      <label>Category<input className="market-text" maxLength={64} value={category} onChange={(e) => setCategory(e.target.value)} /></label>
      <label>Listing state<MarketSelect ariaLabel="Listing state" value={state}
        options={SERVICE_STATES.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))}
        onChange={(value) => setState(value as ServiceState)} /></label>
      <label>Sort by<MarketSelect ariaLabel="Sort by" value={sort}
        options={SERVICE_SORTS.map((value) => ({ value, label: sortLabels[value] }))}
        onChange={(value) => setSort(value as ServiceSort)} /></label>
      <button className="market-button" type="submit">Apply filters</button>
      <button className="market-link" type="button" onClick={() => apply({})}>Clear filters</button>
      {error && <p id={errorId} className="market-warn" role="alert">{error.message}</p>}
    </form>
  );
}
