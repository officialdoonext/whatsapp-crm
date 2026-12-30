import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import { getServerSessionUser } from "@/lib/firebase/session";
import { ensureUserProvisioned } from "@/lib/firebase/provision";
import { normalizeExpiryDate } from "@/lib/auth/user-status";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getServerSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = getAdminDb();
  const snap = await db.collection("profiles").doc(user.id).get();
  if (!snap.exists) {
    const provisioned = await ensureUserProvisioned({
      uid: user.id,
      email: user.email || "",
      fullName:
        typeof user.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name
          : null,
    });
    return NextResponse.json({
      status: provisioned.status || null,
      expiry_date: normalizeExpiryDate(provisioned.expiry_date),
    });
  }

  const data = snap.data()!;
  return NextResponse.json({
    status: data.status ?? null,
    expiry_date: normalizeExpiryDate(data.expiry_date),
  });
}
