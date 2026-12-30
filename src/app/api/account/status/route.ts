import { NextResponse } from "next/server";
import { createClient } from "@/lib/firebase/server-client";
import { checkUserAccess, normalizeExpiryDate } from "@/lib/auth/user-status";
import { ACCESS_CACHE_COOKIE_NAME } from "@/lib/firebase/config";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();

    if (userErr || !user) {
      return NextResponse.json({
        isAllowed: false,
        reason: "unauthenticated",
        message: "No active session found.",
        email: null,
      });
    }

    let profileData: { status?: string | null; expiry_date?: string | null } | null = null;
    try {
      const { data } = await supabase
        .from("profiles")
        .select("status, expiry_date")
        .eq("user_id", user.id)
        .maybeSingle();
      if (data) {
        profileData = {
          status: data.status ?? null,
          expiry_date: normalizeExpiryDate(data.expiry_date),
        };
      }
    } catch {
      // fallback to metadata
    }

    const access = checkUserAccess(user, profileData);

    const res = NextResponse.json({
      ...access,
      email: user.email,
    });

    if (access.isAllowed) {
      res.cookies.set(
        ACCESS_CACHE_COOKIE_NAME,
        `${user.id}::${access.status}::${access.expiryDate || ""}::${Date.now()}`,
        {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          maxAge: 300,
        },
      );
    } else {
      res.cookies.set(ACCESS_CACHE_COOKIE_NAME, "", {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        maxAge: 0,
      });
    }

    return res;
  } catch (err) {
    console.error("[/api/account/status] error:", err);
    return NextResponse.json(
      { error: "Failed to resolve account status" },
      { status: 500 }
    );
  }
}
