import { describe, it, expect } from 'vitest';
import nextConfig from '../../../next.config';

describe('Security Headers & CSP Configuration', () => {
  it('enforces Content-Security-Policy instead of Content-Security-Policy-Report-Only', async () => {
    // nextConfig is wrapped with withNextIntl
    const headers = await nextConfig.headers?.();
    expect(headers).toBeDefined();

    const catchAllRule = headers?.find((rule) => rule.source === '/:path*');
    expect(catchAllRule).toBeDefined();

    const headerKeys = catchAllRule?.headers.map((h) => h.key);
    expect(headerKeys).toContain('Content-Security-Policy');
    expect(headerKeys).not.toContain('Content-Security-Policy-Report-Only');

    const cspHeader = catchAllRule?.headers.find((h) => h.key === 'Content-Security-Policy');
    expect(cspHeader?.value).toContain("default-src 'self'");
    expect(cspHeader?.value).toContain("frame-ancestors 'none'");
    expect(cspHeader?.value).toContain("object-src 'none'");
    expect(cspHeader?.value).toContain("base-uri 'self'");
    expect(cspHeader?.value).toContain("form-action 'self'");
  });
});
