import { NextResponse, type NextRequest } from "next/server";
import { checkUserAccess } from "@/lib/auth/user-status";
import { verifyEdgeSessionCookie } from "@/lib/firebase/session-edge";
import {
  ACCESS_CACHE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
} from "@/lib/firebase/config";

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // Fast path: verified webhook endpoints, background crons, auth endpoints,
  // and public v1 APIs do not require blocking session verification here.
  if (
    pathname.startsWith("/api/whatsapp/webhook") ||
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/api/v1/") ||
    pathname.startsWith("/api/auth/")
  ) {
    return NextResponse.next({ request });
  }

  const response = NextResponse.next({ request });
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  const claims = await verifyEdgeSessionCookie(sessionToken);
  const user = claims
    ? {
        id: claims.uid,
        email: claims.email,
        user_metadata: claims.claims,
      }
    : null;

  // Account status & subscription expiry checks — cached via cookie to avoid
  // a blocking database roundtrip on every single page navigation and request.
  let userAccess = { isAllowed: true, reason: null as string | null };
  if (user) {
    let profileData: { status?: string | null; expiry_date?: string | null } | null =
      null;
    let cachedValid = false;

    const cachedCookie = request.cookies.get(ACCESS_CACHE_COOKIE_NAME)?.value;
    if (cachedCookie) {
      const [cUserId, cStatus, cExpiry, cTime] = cachedCookie.split("::");
      const age = Date.now() - Number(cTime || 0);
      if (
        cUserId === user.id &&
        cStatus === "active" &&
        age >= 0 &&
        age < 300_000
      ) {
        const candidate = {
          status: cStatus,
          expiry_date: cExpiry || null,
        };
        if (checkUserAccess(user, candidate).isAllowed) {
          profileData = candidate;
          cachedValid = true;
        }
      }
    }

    const hasClaimAccess = user.user_metadata?.status !== undefined;
    if (!cachedValid && sessionToken && !hasClaimAccess) {
      const originsToTry = [
        request.nextUrl.origin,
        `http://127.0.0.1:${process.env.PORT || 3000}`,
      ];
      for (const origin of originsToTry) {
        try {
          const accessUrl = new URL("/api/auth/access", origin);
          const res = await fetch(accessUrl, {
            headers: { Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
            cache: "no-store",
          });
          if (res.ok) {
            const data = (await res.json()) as {
              status?: string | null;
              expiry_date?: string | null;
            };
            profileData = data;
            const checked = checkUserAccess(user, data);
            if (checked.isAllowed) {
              const cookieVal = `${user.id}::${checked.status}::${checked.expiryDate || ""}::${Date.now()}`;
              response.cookies.set(ACCESS_CACHE_COOKIE_NAME, cookieVal, {
                path: "/",
                httpOnly: true,
                sameSite: "lax",
                maxAge: 300,
              });
            } else {
              response.cookies.set(ACCESS_CACHE_COOKIE_NAME, "", {
                path: "/",
                httpOnly: true,
                sameSite: "lax",
                maxAge: 0,
              });
            }
            break;
          }
        } catch {
          // Try next origin
        }
      }
    }

    userAccess = checkUserAccess(user, profileData);
  }

  const withResponseCookies = <T extends NextResponse>(target: T): T => {
    response.cookies.getAll().forEach((cookie) => {
      target.cookies.set(cookie);
    });
    return target;
  };

  // Auth pages - redirect to dashboard or onboarding if already logged in.
  if (
    user &&
    (pathname === "/login" ||
      pathname === "/signup" ||
      pathname === "/forgot-password")
  ) {
    const url = request.nextUrl.clone();
    if (!userAccess.isAllowed) {
      url.pathname = "/onboarding";
      url.search = `reason=${encodeURIComponent(userAccess.reason || "inactive")}`;
      return withResponseCookies(NextResponse.redirect(url));
    }

    const inviteToken = request.nextUrl.searchParams.get("invite");
    if (
      inviteToken &&
      (pathname === "/login" || pathname === "/signup")
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`;
      url.search = "";
    } else {
      url.pathname = "/dashboard";
      url.search = "";
    }
    return withResponseCookies(NextResponse.redirect(url));
  }

  // If user is allowed and visits /onboarding, redirect directly to /dashboard
  if (user && userAccess.isAllowed && pathname === "/onboarding") {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return withResponseCookies(NextResponse.redirect(url));
  }

  // Every top-level route under src/app/(dashboard)/ belongs here —
  // middleware.test.ts reads that directory and fails on a missing one.
  const protectedPaths = [
    "/dashboard",
    "/inbox",
    "/contacts",
    "/pipelines",
    "/broadcasts",
    "/automations",
    "/flows",
    "/agents",
    "/notifications",
    "/settings",
    "/commerce",
    "/orders",
    "/payments",
    "/store",
    "/products",
    "/product-types",
    "/categories",
    "/variants",
    "/coupons",
    "/integrations",
  ];
  const isProtectedPath = protectedPaths.some((path) =>
    pathname.startsWith(path),
  );

  if (!user && isProtectedPath) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return withResponseCookies(NextResponse.redirect(url));
  }

  if (user && isProtectedPath && !userAccess.isAllowed) {
    const url = request.nextUrl.clone();
    url.pathname = "/onboarding";
    url.search = `reason=${encodeURIComponent(userAccess.reason || "inactive")}`;
    return withResponseCookies(NextResponse.redirect(url));
  }

  // API routes that need auth (not webhooks or status checks)
  if (
    !user &&
    pathname.startsWith("/api/whatsapp/") &&
    !pathname.includes("/webhook")
  ) {
    return withResponseCookies(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    );
  }

  if (
    user &&
    !userAccess.isAllowed &&
    pathname.startsWith("/api/") &&
    !pathname.startsWith("/api/account/status") &&
    !pathname.startsWith("/api/account/delete") &&
    !pathname.startsWith("/api/invitations/") &&
    !pathname.includes("/webhook")
  ) {
    return withResponseCookies(
      NextResponse.json(
        {
          error: "Account inactive or subscription expired",
          reason: userAccess.reason,
        },
        { status: 403 },
      ),
    );
  }

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw\\.js|manifest\\.json|.*\\.(?:svg|png|jpg|jpeg|gif|webp|webmanifest)$).*)",
  ],
};
