"use client";

import type { SearchSuggestion } from "@ecom/validation";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type KeyboardEvent } from "react";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => { setV(value); }, ms);
    return () => { clearTimeout(t); };
  }, [value, ms]);
  return v;
}

async function fetchSuggestions(q: string, signal: AbortSignal): Promise<SearchSuggestion[]> {
  const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(q)}`, { signal });
  if (!res.ok) return [];
  return (await res.json()) as SearchSuggestion[];
}

const hrefFor = (s: SearchSuggestion) => (s.kind === "category" ? `/c/${s.slug}` : `/p/${s.slug}`);

/**
 * Search box with type-ahead suggestions (ARIA combobox). Without JavaScript it
 * is a plain GET form to /search.
 */
export function SearchBox() {
  const router = useRouter();
  const listId = useId();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const q = useDebounced(value.trim(), 150);

  const { data: suggestions = [] } = useQuery({
    queryKey: ["suggest", q],
    queryFn: ({ signal }) => fetchSuggestions(q, signal),
    enabled: q.length >= 2,
    staleTime: 60_000,
  });
  const shown = open && q.length >= 2 ? suggestions : [];

  const go = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && shown.length) {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (i + 1) % shown.length);
    } else if (e.key === "ArrowUp" && shown.length) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? shown.length - 1 : i - 1));
    } else if (e.key === "Enter" && active >= 0 && shown[active]) {
      e.preventDefault();
      go(hrefFor(shown[active]));
    } else if (e.key === "Escape") {
      setOpen(false);
      setActive(-1);
    }
  };

  return (
    <form action="/search" method="get" role="search" className="relative">
      <label htmlFor={`${listId}-input`} className="sr-only">Search products</label>
      <input
        id={`${listId}-input`}
        name="q"
        type="search"
        value={value}
        placeholder="Search products"
        autoComplete="off"
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 && shown[active] ? `${listId}-${String(active)}` : undefined}
        maxLength={100}
        onChange={(e) => { setValue(e.target.value); setOpen(true); setActive(-1); }}
        onFocus={() => { setOpen(true); }}
        onBlur={() => { setTimeout(() => { setOpen(false); }, 120); }}
        onKeyDown={onKeyDown}
        className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm"
      />
      <ul
        id={listId}
        role="listbox"
        aria-label="Suggestions"
        hidden={shown.length === 0}
        className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-border bg-background shadow-lg"
      >
        {shown.map((s, i) => (
          <li
            key={`${s.kind}:${s.slug}`}
            id={`${listId}-${String(i)}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => { e.preventDefault(); go(hrefFor(s)); }}
            className={`flex cursor-pointer items-center justify-between px-3 py-2 text-sm ${i === active ? "bg-muted" : ""}`}
          >
            <span>{s.label}</span>
            {s.kind === "category" && <span className="text-xs text-muted-foreground">Category</span>}
          </li>
        ))}
      </ul>
    </form>
  );
}
