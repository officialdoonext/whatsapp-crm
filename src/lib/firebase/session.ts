import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getAdminAuth } from "./admin";
import { ACCESS_CACHE_COOKIE_NAME, SESSION_COOKIE_NAME } from "./config";

/** 14 days (Firebase session cookie maximum). */
export const SESSION_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;

export interface ServerAuthUser {
  id: string;
  email: string | null;
  email_confirmed_at: string | null;
  created_at?: string | null;
  user_metadata: Record<string, unknown>;
}

function toServerAuthUser(decoded: DecodedIdToken): ServerAuthUser {
  return {
    id: decoded.uid,
    email: decoded.email ?? null,
    email_confirmed_at: decoded.email_verified ? new Date().toISOString() : null,
    created_at: decoded.auth_time ? new Date(decoded.auth_time * 1000).toISOString() : null,
    user_metadata: {
      full_name: decoded.name ?? null,
      avatar_url: decoded.picture ?? null,
      ...(typeof decoded.status === "string" ? { status: decoded.status } : {}),
      ...(typeof decoded.expiry_date === "string"
        ? { expiry_date: decoded.expiry_date }
        : {}),
    },
  };
}

export async function verifySessionCookieValue(
  cookieValue: string | undefined | null,
  checkRevoked = true,
): Promise<ServerAuthUser | null> {
  if (!cookieValue) return null;
  const auth = getAdminAuth();
  try {
    const decoded = await auth.verifySessionCookie(cookieValue, checkRevoked);
    return toServerAuthUser(decoded);
  } catch (err) {
    // Also tolerate a raw Firebase ID token if sent explicitly (e.g. Bearer)
    try {
      const decodedId = await auth.verifyIdToken(cookieValue, checkRevoked);
      return toServerAuthUser(decodedId);
    } catch {
      const code = (err as { code?: string })?.code;
      if (code && code !== "auth/session-cookie-expired" && code !== "auth/argument-error") {
        console.warn("[firebase/session] session verification failed:", code);
      }
      return null;
    }
  }
}

export async function getServerSessionUser(): Promise<ServerAuthUser | null> {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!sessionCookie) return null;
  return verifySessionCookieValue(sessionCookie, true);
}

export function setSessionCookieOnResponse(
  response: NextResponse,
  sessionCookie: string,
): void {
  response.cookies.set(SESSION_COOKIE_NAME, sessionCookie, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookiesOnResponse(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  response.cookies.set(ACCESS_CACHE_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}
