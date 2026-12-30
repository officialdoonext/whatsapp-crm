import { NextResponse } from "next/server";
import { getAdminAuth } from "@/lib/firebase/admin";
import {
  clearSessionCookiesOnResponse,
  getServerSessionUser,
} from "@/lib/firebase/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/auth/revoke — revokes all Firebase refresh tokens across all
 * devices for the caller and clears local session cookies ("Sign out everywhere").
 */
export async function POST() {
  try {
    const user = await getServerSessionUser();
    if (user) {
      await getAdminAuth().revokeRefreshTokens(user.id);
    }
    const res = NextResponse.json({ ok: true });
    clearSessionCookiesOnResponse(res);
    return res;
  } catch (err) {
    console.error("[POST /api/auth/revoke] Error:", err);
    return NextResponse.json(
      { error: "Failed to revoke sessions" },
      { status: 500 },
    );
  }
}
