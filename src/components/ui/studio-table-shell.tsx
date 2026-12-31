"use client";

import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface StudioTableShellProps {
  /** Left side of the Studio toolbar (search / filter input or pills). */
  toolbarLeft?: ReactNode;
  /** Right side of the Studio toolbar (Sort, Refresh, primary action CTA). */
  toolbarRight?: ReactNode;
  /** Table element or empty/loading state content. */
  children: ReactNode;
  /** Optional pagination & record-count footer matching Studio grid style. */
  pagination?: {
    page: number;
    totalPages: number;
    totalItems?: number;
    itemLabel?: string;
    onPrev: () => void;
    onNext: () => void;
    disabled?: boolean;
  };
  /** Optional right-side footer slot (e.g., view toggle or summary). */
  footerRight?: ReactNode;
  className?: string;
}

/**
 * Crisp developer-studio data-grid frame inspired by Supabase Studio Table Editor:
 * hairline 1px border, integrated top filter/action bar, full-bleed bordered table,
 * and compact bottom pagination bar.
 */
export function StudioTableShell({
  toolbarLeft,
  toolbarRight,
  children,
  pagination,
  footerRight,
  className,
}: StudioTableShellProps) {
  const showToolbar = Boolean(toolbarLeft || toolbarRight);
  const showFooter = Boolean(pagination || footerRight);

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-border bg-card shadow-2xs",
        className,
      )}
    >
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
            {toolbarLeft}
          </div>
          {toolbarRight && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {toolbarRight}
            </div>
          )}
        </div>
      )}

      <div className="w-full">{children}</div>

      {showFooter && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
          {pagination ? (
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon-xs"
                onClick={pagination.onPrev}
                disabled={pagination.disabled || pagination.page <= 1}
                aria-label="Previous page"
              >
                <ArrowLeft className="size-3.5" />
              </Button>
              <span>Page</span>
              <span className="inline-flex h-6 min-w-7 items-center justify-center rounded border border-border bg-background px-1.5 font-mono text-[12px] font-medium text-foreground">
                {pagination.page}
              </span>
              <span>of {Math.max(1, pagination.totalPages)}</span>
              <Button
                variant="outline"
                size="icon-xs"
                onClick={pagination.onNext}
                disabled={
                  pagination.disabled ||
                  pagination.page >= Math.max(1, pagination.totalPages)
                }
                aria-label="Next page"
              >
                <ArrowRight className="size-3.5" />
              </Button>
              {typeof pagination.totalItems === "number" && (
                <span className="ml-2 text-[12px] text-muted-foreground">
                  {pagination.totalItems}{" "}
                  {pagination.itemLabel ??
                    (pagination.totalItems === 1 ? "record" : "records")}
                </span>
              )}
            </div>
          ) : (
            <div />
          )}
          {footerRight ? <div className="flex items-center gap-2">{footerRight}</div> : null}
        </div>
      )}
    </div>
  );
}
