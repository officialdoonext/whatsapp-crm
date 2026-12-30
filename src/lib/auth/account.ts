// ============================================================
// Server-side account context — for API routes and server
// components. Reads the caller's profile + account in one round
// trip and verifies role on demand.
//
// IMPORTANT: this module is server-only. It imports the Supabase
// SSR client (`@/lib/supabase/server`), which reads `next/headers`
// cookies. Importing it from a client component will fail at
// build time with the standard Next.js "You're importing a
// component that needs `next/headers`" error — that's the
// boundary check; we don't need the `server-only` package.
//
// Calling convention
// ------------------
// API routes don't need to redo `supabase.auth.getUser()` — they
// receive a fully-loaded context from `requireRole`:
//
//   try {
//     const ctx = await requireRole("admin");
//     // ctx.supabase — the SSR client (RLS scoped to this user)
//     // ctx.userId  — auth.uid()
//     // ctx.accountId / ctx.role / ctx.account
//   } catch (err) {
//     return errorResponse(err); // see toErrorResponse() below
//   }
// ============================================================

import { NextResponse } from "next/server";
import { createClient, type AppDbClient } from "@/lib/firebase/server-client";
import { hasMinRole, isAccountRole, type AccountRole } from "./roles";
import { checkUserAccess } from "./user-status";
import { getT } from "@/lib/i18n/translate";

const t = getT("LibErrors.auth");

// ------------------------------------------------------------
// Errors
//
// Custom classes so API routes can map a single `catch` to the
// right HTTP status without sprinkling 401/403 strings everywhere.
// ------------------------------------------------------------

export class UnauthorizedError extends Error {
  readonly status = 401 as const;
  constructor(message = t("unauthorized")) {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  readonly status = 403 as const;
  constructor(message = t("forbidden")) {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * Convert one of the typed errors above (or anything else) into a
 * `NextResponse`. Routes can do:
 *
 *   } catch (err) {
 *     return toErrorResponse(err);
 *   }
 *
 * Unknown errors collapse to 500 with the generic message — we
 * never leak `err.message` for non-classified errors to keep
 * server internals out of the wire.
 */
export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("[toErrorResponse] uncategorized error:", err);
  return NextResponse.json({ error: t("internal") }, { status: 500 });
}

// ------------------------------------------------------------
// Account context
// ------------------------------------------------------------

export interface AccountContext {
  /** Firebase server client scoped to the caller session. */
  supabase: AppDbClient;
  /** Firebase Auth UID for the caller. Always defined when this resolves. */
  userId: string;
  /** Caller's account_id from their profile row. */
  accountId: string;
  /** Caller's role within their account. */
  role: AccountRole;
  /** Lightweight account meta — id + name. */
  account: { id: string; name: string };
}

// In-memory cache for resolved account context (60s TTL).
// Drastically speeds up high-frequency API endpoints (like sending messages and fetching contacts).
interface CachedAccountContext {
  userId: string;
  accountId: string;
  role: AccountRole;
  account: { id: string; name: string };
  status?: string;
  expiryDate?: string;
  cachedAt: number;
}

const accountContextCache = new Map<string, CachedAccountContext>();
const CACHE_TTL_MS = 60_000;

export function clearAccountCache(userId?: string) {
  if (userId) accountContextCache.delete(userId);
  else accountContextCache.clear();
}

/**
 * Resolve the caller's user + account + role in one round trip.
 *
 * Throws `UnauthorizedError` if there's no Supabase session.
 * Throws `ForbiddenError` if the profile is missing account
 * fields (shouldn't happen post-017 migration; defensive guard
 * against profile rows that pre-date the backfill or were
 * inserted by hand).
 *
 * Use `requireRole(min)` instead when the route also needs a
 * minimum-role check — it's a thin wrapper over this.
 */
export async function getCurrentAccount(opts?: { bypassCache?: boolean }): Promise<AccountContext> {
  const supabase = await createClient();

  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();
  if (userErr || !user) {
    throw new UnauthorizedError();
  }

  // Fast path: use in-memory account context cache if fresh (unless in unit test or explicitly bypassed)
  const isTest = process.env.NODE_ENV === 'test';
  if (!opts?.bypassCache && !isTest) {
    const cached = accountContextCache.get(user.id);
    if (cached && Date.now() - cached.cachedAt < CACHE_TTL_MS) {
      const access = checkUserAccess(user, { status: cached.status, expiry_date: cached.expiryDate });
      if (!access.isAllowed && (user.user_metadata?.status !== undefined || cached.status !== undefined)) {
        throw new ForbiddenError(access.message);
      }
      return {
        supabase,
        userId: cached.userId,
        accountId: cached.accountId,
        role: cached.role,
        account: cached.account,
      };
    }
  }

  const { data, error } = await supabase
    .from("profiles")
    .select("account_id, account_role, status, expiry_date")
    .eq("user_id", user.id)
    .maybeSingle();

  if (error) {
    console.error("[getCurrentAccount] profile fetch error:", error);
    throw new ForbiddenError(t("loadContext"));
  }
  if (!data || !data.account_id || !data.account_role) {
    // Pre-migration profile, or a manual insert that skipped the
    // signup trigger. The user is authenticated but the app has
    // no way to scope their queries — treat as forbidden.
    throw new ForbiddenError(t("notLinked"));
  }
  if (!isAccountRole(data.account_role)) {
    // The DB enum should make this impossible, but a future
    // migration that broadens the enum without updating TS would
    // hit this — surface it rather than silently widening.
    throw new ForbiddenError(`Unknown account role: ${data.account_role}`);
  }

  const access = checkUserAccess(user, data as unknown as { status?: string; expiry_date?: string });
  if (!access.isAllowed && (user.user_metadata?.status !== undefined || (data as unknown as { status?: string }).status !== undefined)) {
    throw new ForbiddenError(access.message);
  }

  // Load the account with a plain point lookup by id rather than an
  // embedded FK join (`account:accounts!inner(...)`). The embed forces
  // PostgREST to resolve the profiles.account_id → accounts.id
  // relationship from its schema cache; when that cache is stale — a
  // common Supabase state right after a migration adds the FK, or when
  // migrations are applied out of band — the embed fails hard with
  // PGRST200 ("could not find a relationship … in the schema cache")
  // and takes down the entire account context (issue #294). A lookup by
  // id needs no relationship inference and is gated by the same accounts
  // RLS, so it stays robust against cache staleness and older schemas.
  const { data: account, error: accountErr } = await supabase
    .from("accounts")
    .select("id, name")
    .eq("id", data.account_id)
    .maybeSingle();

  if (accountErr) {
    console.error("[getCurrentAccount] account fetch error:", accountErr);
    throw new ForbiddenError(t("loadContext"));
  }
  if (!account) {
    // account_id points at no readable account row — orphaned profile
    // or an RLS gap. Same "can't scope this user" outcome as above.
    throw new ForbiddenError(t("notLinked"));
  }

  if (!isTest && access.isAllowed) {
    accountContextCache.set(user.id, {
      userId: user.id,
      accountId: data.account_id,
      role: data.account_role,
      account: { id: account.id, name: account.name },
      status: (data as unknown as { status?: string })?.status,
      expiryDate: (data as unknown as { expiry_date?: string })?.expiry_date,
      cachedAt: Date.now(),
    });
  } else {
    accountContextCache.delete(user.id);
  }

  return {
    supabase,
    userId: user.id,
    accountId: data.account_id,
    role: data.account_role,
    account: { id: account.id, name: account.name },
  };
}

/**
 * Resolve the caller's account context and enforce a minimum role.
 *
 * Throws `UnauthorizedError` / `ForbiddenError` as documented on
 * `getCurrentAccount`, plus `ForbiddenError("Insufficient role")`
 * when the caller is below `min`.
 */
export async function requireRole(min: AccountRole): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!hasMinRole(ctx.role, min)) {
    throw new ForbiddenError(
      t("requiresRole", { min: t(`roleNames.${min}`) }),
    );
  }
  return ctx;
}
