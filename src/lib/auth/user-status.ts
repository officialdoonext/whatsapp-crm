import type { ServerAuthUser } from "@/lib/firebase/session";

export interface UserProfileStatus {
  status?: string | null;
  expiry_date?: unknown;
}

export type BlockReason = "unauthenticated" | "inactive" | "expired" | "no_expiry";

export interface UserAccessResult {
  isAllowed: boolean;
  reason: BlockReason | null;
  message: string;
  status: string;
  expiryDate: string | null;
}

export const ADMIN_CONTACT_PHONE = "8143538314";
export const ADMIN_CONTACT_PHONE_INTL = "+918143538314";
export const WHATSAPP_PREFILLED_MESSAGE = "request forenable CRM whats app automation";

/**
 * Normalize Firestore Timestamps, ISO-8601 strings, Postgres timestamp strings
 * (e.g. "2027-06-01 12:26:36.209127+00"), or YYYY-MM-DD strings into a valid
 * ISO-8601 UTC string, or null when empty/unparseable.
 */
export function normalizeExpiryDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;

  if (typeof raw === "object") {
    const maybeTs = raw as {
      toDate?: () => Date;
      _seconds?: number;
      seconds?: number;
    };
    if (typeof maybeTs.toDate === "function") {
      const d = maybeTs.toDate();
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const secs =
      typeof maybeTs._seconds === "number"
        ? maybeTs._seconds
        : typeof maybeTs.seconds === "number"
          ? maybeTs.seconds
          : null;
    if (secs !== null) {
      return new Date(secs * 1000).toISOString();
    }
    return null;
  }

  if (typeof raw !== "string") return null;
  let str = raw.trim();
  if (!str) return null;

  // Date-only "YYYY-MM-DD" -> end of that UTC day
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return `${str}T23:59:59.999Z`;
  }

  // Postgres format: "2027-06-01 12:26:36.209127+00" -> ISO "2027-06-01T12:26:36.209Z"
  const pgMatch = str.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i,
  );
  if (pgMatch) {
    const [, datePart, timePart, frac = "", tz = "Z"] = pgMatch;
    const ms = frac ? `.${frac.slice(0, 3).padEnd(3, "0")}` : "";
    let normTz = tz;
    if (/^[+-]\d{2}$/.test(normTz)) {
      normTz = `${normTz}:00`;
    } else if (/^[+-]\d{4}$/.test(normTz)) {
      normTz = `${normTz.slice(0, 3)}:${normTz.slice(3)}`;
    }
    str = `${datePart}T${timePart}${ms}${normTz}`;
  }

  const ts = new Date(str).getTime();
  return Number.isNaN(ts) ? str : new Date(ts).toISOString();
}

/**
 * Checks whether an authenticated user meets the strict requirements
 * to enter the CRM:
 * 1. Status MUST be strictly 'active'
 * 2. Expiry date MUST be set and NOT exceeded (in the future)
 */
export function checkUserAccess(
  user: Pick<ServerAuthUser, "id" | "user_metadata"> | null | undefined,
  profile?: UserProfileStatus | null
): UserAccessResult {
  if (!user) {
    return {
      isAllowed: false,
      reason: "unauthenticated",
      message: "Please sign in to access your account.",
      status: "unauthenticated",
      expiryDate: null,
    };
  }

  // 1. Resolve status (check profile row first, fallback to user metadata, default to 'inactive')
  const rawStatus =
    (profile?.status as string | null | undefined) ??
    (user.user_metadata?.status as string | null | undefined) ??
    "inactive";
  const status = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "inactive";

  // 2. Resolve expiry date
  const expiryDate = normalizeExpiryDate(
    profile?.expiry_date ?? user.user_metadata?.expiry_date ?? null,
  );

  // 3. Strict Check: Status must be 'active'
  if (status !== "active") {
    return {
      isAllowed: false,
      reason: "inactive",
      message: "Your account is currently inactive. Please contact the administrator to activate your account.",
      status,
      expiryDate,
    };
  }

  // 4. Strict Check: Expiry date must exist
  if (!expiryDate) {
    return {
      isAllowed: false,
      reason: "no_expiry",
      message: "Your account subscription expiry date is not configured. Please contact the administrator.",
      status,
      expiryDate: null,
    };
  }

  // 5. Strict Check: Expiry date must not be exceeded
  const expiryTimestamp = new Date(expiryDate).getTime();
  if (isNaN(expiryTimestamp) || expiryTimestamp <= Date.now()) {
    return {
      isAllowed: false,
      reason: "expired",
      message: "Your account subscription has expired. Please contact the administrator to renew your access.",
      status,
      expiryDate,
    };
  }

  return {
    isAllowed: true,
    reason: null,
    message: "Access granted.",
    status,
    expiryDate,
  };
}

/**
 * Builds the WhatsApp direct chat link with prefilled message
 */
export function buildWhatsAppAdminUrl(userEmail?: string | null): string {
  const emailNote = userEmail ? ` (Account: ${userEmail})` : "";
  const fullMessage = `${WHATSAPP_PREFILLED_MESSAGE}${emailNote}`;
  return `https://wa.me/91${ADMIN_CONTACT_PHONE}?text=${encodeURIComponent(fullMessage)}`;
}

/**
 * Builds the tel: call URL for direct contact
 */
export function buildCallAdminUrl(): string {
  return `tel:${ADMIN_CONTACT_PHONE}`;
}
