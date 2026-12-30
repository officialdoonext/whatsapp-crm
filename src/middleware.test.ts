import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME } from "@/lib/firebase/config";

let mockClaims: {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  claims: Record<string, unknown>;
} | null = null;

vi.mock("@/lib/firebase/session-edge", () => ({
  verifyEdgeSessionCookie: async () => mockClaims,
}));

const { middleware } = await import("./middleware");

beforeEach(() => {
  mockClaims = null;
});

afterEach(() => vi.clearAllMocks());

describe("middleware — Firebase session verification & redirects", () => {
  it("redirects a signed-in user off /login to /dashboard", async () => {
    mockClaims = {
      uid: "user-1",
      email: "user@example.com",
      emailVerified: true,
      claims: {
        status: "active",
        expiry_date: "2099-01-01T00:00:00.000Z",
      },
    };

    const req = new NextRequest("https://app.test/login");
    req.cookies.set(SESSION_COOKIE_NAME, "valid-session");
    const res = await middleware(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
  });

  it("redirects an unauth user on /dashboard to /login", async () => {
    mockClaims = null;

    const res = await middleware(new NextRequest("https://app.test/dashboard"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("redirects a signed-in user with an invite token to /join/<token>", async () => {
    mockClaims = {
      uid: "user-1",
      email: "user@example.com",
      emailVerified: true,
      claims: {
        status: "active",
        expiry_date: "2099-01-01T00:00:00.000Z",
      },
    };

    const res = await middleware(
      new NextRequest("https://app.test/login?invite=abc123"),
    );

    expect(res.headers.get("location")).toContain("/join/abc123");
  });

  it("passes through for an active signed-in user on a protected page", async () => {
    mockClaims = {
      uid: "user-1",
      email: "user@example.com",
      emailVerified: true,
      claims: {
        status: "active",
        expiry_date: "2099-01-01T00:00:00.000Z",
      },
    };

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    expect(res.headers.get("location")).toBeNull();
  });

  it("redirects an inactive user to /onboarding?reason=inactive", async () => {
    mockClaims = {
      uid: "user-1",
      email: "user@example.com",
      emailVerified: true,
      claims: { status: "inactive" },
    };

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/onboarding");
    expect(res.headers.get("location")).toContain("reason=inactive");
  });

  it("redirects an expired user to /onboarding?reason=expired", async () => {
    mockClaims = {
      uid: "user-1",
      email: "user@example.com",
      emailVerified: true,
      claims: {
        status: "active",
        expiry_date: "2020-01-01T00:00:00.000Z",
      },
    };

    const res = await middleware(new NextRequest("https://app.test/inbox"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/onboarding");
    expect(res.headers.get("location")).toContain("reason=expired");
  });
});

describe("middleware — every dashboard route requires a session", () => {
  const dashboardRoutes = readdirSync(join(__dirname, "app", "(dashboard)"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/${entry.name}`);

  it("finds the dashboard route group", () => {
    expect(dashboardRoutes).toContain("/dashboard");
  });

  it.each(dashboardRoutes)(
    "redirects a signed-out visitor from %s to /login",
    async (route) => {
      mockClaims = null;

      const res = await middleware(
        new NextRequest(`https://app.test${route}`),
      );

      expect(res.status).toBe(307);
      expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    },
  );
});
