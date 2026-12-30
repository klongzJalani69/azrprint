"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";

export const PAGE_SIZE = 10;

/**
 * Client-side paging: shows `pageSize` items per page by slicing the list at
 * page * pageSize. Goes back to page 1 when `resetKey` changes (new filter or
 * search) and stays on a valid page when items are deleted.
 */
export function usePagination<T>(items: T[], resetKey = "", pageSize = PAGE_SIZE) {
  const [state, setState] = useState({ page: 0, key: resetKey });
  // Filters changed: start again from the first page (adjusting state while rendering).
  if (state.key !== resetKey) setState({ page: 0, key: resetKey });

  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(state.key === resetKey ? state.page : 0, totalPages - 1);
  const start = page * pageSize;

  return {
    page,
    totalPages,
    total: items.length,
    start,
    pageSize,
    pageItems: items.slice(start, start + pageSize),
    // Clamped when rendering, so this also works from effects that ran before the list loaded.
    setPage: (next: number) => setState({ page: Math.max(0, next), key: resetKey }),
  };
}

/** Page numbers to show: first, last, and a window around the current page. */
function pageList(page: number, totalPages: number): (number | "gap")[] {
  const out: (number | "gap")[] = [];
  for (let i = 0; i < totalPages; i++) {
    if (i === 0 || i === totalPages - 1 || Math.abs(i - page) <= 1) out.push(i);
    else if (out[out.length - 1] !== "gap") out.push("gap");
  }
  return out;
}

/** "Showing 11–20 of 45" with Previous / page numbers / Next. Hidden when everything fits on one page. */
export function Pagination({
  page,
  totalPages,
  total,
  start,
  pageSize,
  setPage,
  label = "items",
  className = "",
}: {
  page: number;
  totalPages: number;
  total: number;
  start: number;
  pageSize: number;
  setPage: (page: number) => void;
  /** Plural noun for the count, e.g. "orders". */
  label?: string;
  className?: string;
}) {
  if (total <= pageSize) return null;

  const btn =
    "inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-lg border border-pp-border bg-white px-3 text-sm font-semibold hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40";

  return (
    <nav
      aria-label={`${label} pages`}
      className={`flex flex-wrap items-center justify-between gap-3 ${className}`}
    >
      <p className="text-sm text-pp-muted" aria-live="polite">
        Showing <span className="tnum font-medium text-slate-900">{start + 1}–{Math.min(start + pageSize, total)}</span> of{" "}
        <span className="tnum font-medium text-slate-900">{total}</span> {label}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={btn} disabled={page === 0} onClick={() => setPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" aria-hidden />
          Previous
        </button>
        {pageList(page, totalPages).map((p, i) =>
          p === "gap" ? (
            <span key={`gap-${i}`} className="px-1 text-pp-muted" aria-hidden>
              …
            </span>
          ) : (
            <button
              key={p}
              type="button"
              aria-label={`Page ${p + 1}`}
              aria-current={p === page ? "page" : undefined}
              onClick={() => setPage(p)}
              className={
                p === page
                  ? "inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg bg-pp-primary px-3 text-sm font-semibold text-white"
                  : `${btn} hidden sm:inline-flex`
              }
            >
              {p + 1}
            </button>
          )
        )}
        <button type="button" className={btn} disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)}>
          Next
          <ChevronRight className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </nav>
  );
}
