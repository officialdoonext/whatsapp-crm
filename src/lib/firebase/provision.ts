import crypto from "node:crypto";
import { getAdminDb } from "./admin";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import type { AccountRole } from "@/lib/auth/roles";

export interface ProvisionedProfile {
  id: string;
  user_id: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[];
  account_id: string;
  account_role: AccountRole;
  status: string;
  expiry_date: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Ensures a newly created (or legacy) Firebase Auth user has a Firestore
 * `profiles` document and an owning personal `accounts` document, mirroring
 * Supabase migration 001 + 017's `handle_new_user()` trigger.
 *
 * Uses a Firestore transaction keyed on `profiles/{uid}` so concurrent login /
 * session-sync / API calls can never create duplicate accounts for one user.
 */
export async function ensureUserProvisioned(input: {
  uid: string;
  email: string;
  fullName?: string | null;
  avatarUrl?: string | null;
  status?: string | null;
  expiryDate?: string | null;
}): Promise<ProvisionedProfile> {
  const db = getAdminDb();
  const profileRef = db.collection("profiles").doc(input.uid);

  return db.runTransaction(async (tx) => {
    const existingSnap = await tx.get(profileRef);
    const nowIso = new Date().toISOString();

    if (existingSnap.exists) {
      const existing = existingSnap.data() as Record<string, unknown>;
      const patch: Record<string, unknown> = {};

      if (input.email && existing.email !== input.email) {
        patch.email = input.email;
      }
      if (input.fullName && !existing.full_name) {
        patch.full_name = input.fullName;
      }
      if (input.avatarUrl && !existing.avatar_url) {
        patch.avatar_url = input.avatarUrl;
      }

      if (Object.keys(patch).length > 0) {
        patch.updated_at = nowIso;
        tx.update(profileRef, patch);
      }

      return {
        ...(existing as unknown as ProvisionedProfile),
        ...patch,
        id: existingSnap.id,
        user_id: String(existing.user_id || existingSnap.id),
      } as ProvisionedProfile;
    }

    const accountId = crypto.randomUUID();
    const accountName =
      input.fullName?.trim() || input.email || "My Workspace";
    const accountRef = db.collection("accounts").doc(accountId);

    const accountDoc = {
      id: accountId,
      name: accountName,
      owner_user_id: input.uid,
      default_currency: DEFAULT_CURRENCY,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const profileDoc: ProvisionedProfile = {
      id: input.uid,
      user_id: input.uid,
      full_name: input.fullName?.trim() || null,
      email: input.email,
      avatar_url: input.avatarUrl || null,
      role: "owner",
      beta_features: [],
      account_id: accountId,
      account_role: "owner",
      status: input.status || "inactive",
      expiry_date: input.expiryDate ?? null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    tx.set(accountRef, accountDoc);
    tx.set(profileRef, profileDoc);

    return profileDoc;
  });
}
