import { NextResponse } from "next/server";
import { getAdminAuth } from "@/lib/firebase/admin";
import { ensureUserProvisioned } from "@/lib/firebase/provision";
import {
  clearSessionCookiesOnResponse,
  getServerSessionUser,
  SESSION_MAX_AGE_SECONDS,
  setSessionCookieOnResponse,
} from "@/lib/firebase/session";
import { ACCESS_CACHE_COOKIE_NAME } from "@/lib/firebase/config";
import { checkUserAccess } from "@/lib/auth/user-status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getServerSessionUser();
    return NextResponse.json({ user });
  } catch {
    return NextResponse.json({ user: null });
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      idToken?: unknown;
      fullName?: unknown;
    };
    const idToken = typeof body.idToken === "string" ? body.idToken : "";
    if (!idToken) {
      return NextResponse.json({ error: "Missing idToken" }, { status: 400 });
    }

    const adminAuth = getAdminAuth();
    const decoded = await adminAuth.verifyIdToken(idToken, true);

    const profile = await ensureUserProvisioned({
      uid: decoded.uid,
      email: decoded.email || "",
      fullName:
        (typeof body.fullName === "string" && body.fullName.trim()) ||
        (typeof decoded.name === "string" ? decoded.name : null),
      avatarUrl: typeof decoded.picture === "string" ? decoded.picture : null,
      status:
        typeof decoded.status === "string" ? decoded.status : "inactive",
      expiryDate:
        typeof decoded.expiry_date === "string" ? decoded.expiry_date : null,
    });

    const sessionCookie = await adminAuth.createSessionCookie(idToken, {
      expiresIn: SESSION_MAX_AGE_SECONDS * 1000,
    });

    const res = NextResponse.json({
      ok: true,
      user: {
        id: decoded.uid,
        email: decoded.email ?? null,
      },
    });
    setSessionCookieOnResponse(res, sessionCookie);
    const access = checkUserAccess(
      { id: decoded.uid, user_metadata: {} },
      { status: profile.status, expiry_date: profile.expiry_date },
    );
    if (access.isAllowed) {
      res.cookies.set(
        ACCESS_CACHE_COOKIE_NAME,
        `${decoded.uid}::${access.status}::${access.expiryDate || ""}::${Date.now()}`,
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
    console.error("[POST /api/auth/session] Error:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to create session",
      },
      { status: 401 },
    );
  }
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  clearSessionCookiesOnResponse(res);
  return res;
}
