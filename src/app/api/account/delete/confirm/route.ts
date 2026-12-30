import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { createAdminClient } from "@/lib/firebase/server-client";
import { cascadeDeleteAccount } from "@/lib/firebase/rpc";
import { clearSessionCookiesOnResponse } from "@/lib/firebase/session";
import { verifyDeletionCode } from "@/lib/auth/deletion-store";

export async function POST(req: Request) {
  try {
    const { supabase, userId, accountId } = await requireRole("owner");

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user?.email) {
      return NextResponse.json({ error: "No email associated with this user." }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const { email, code } = body;

    if (!email || !code || typeof code !== "string") {
      return NextResponse.json(
        { error: "Email and 6-digit verification code are required." },
        { status: 400 }
      );
    }

    if (email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
      return NextResponse.json(
        { error: "The provided email does not match your account." },
        { status: 400 }
      );
    }

    // Verify 6-digit code
    const isCodeValid = await verifyDeletionCode(accountId, user.email, code);
    if (!isCodeValid) {
      return NextResponse.json(
        { error: "Invalid or expired confirmation code. Please check your email or request a new code." },
        { status: 400 }
      );
    }

    const admin = createAdminClient();

    // 1. Delete all Firestore data belonging to this account cleanly.
    await cascadeDeleteAccount(accountId);

    // 2. Delete the user from Firebase Auth
    try {
      await admin.auth.admin.deleteUser(userId);
    } catch (userDeleteError) {
      console.warn("[account/delete/confirm] auth.admin.deleteUser warning:", userDeleteError);
    }

    const res = NextResponse.json({
      success: true,
      message: "Account and all associated data have been permanently deleted.",
    });
    clearSessionCookiesOnResponse(res);
    return res;
  } catch (err) {
    return toErrorResponse(err);
  }
}
