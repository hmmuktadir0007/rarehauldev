import { describe, expect, it } from "vitest";
import { buildCsp, isAllowedExternalDomain } from "../src/csp.js";

describe("Content Security Policy (spec §14 / §3A.8)", () => {
  it("blocks inline scripts: script-src has a nonce and never 'unsafe-inline'", () => {
    const csp = buildCsp("test-nonce-123");
    expect(csp).toContain("script-src 'self' 'nonce-test-nonce-123'");
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src"))!;
    expect(scriptSrc).not.toContain("unsafe-inline");
    expect(scriptSrc).not.toContain("unsafe-eval");
  });

  it("is same-origin only when no allow-list is configured", () => {
    const csp = buildCsp("n");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toContain("evil.example.com");
  });

  it("adds allow-listed domains to connect/img/font sources, never to script-src", () => {
    const csp = buildCsp("n", { allowedDomains: ["analytics.example.com"] });
    expect(csp).toContain("connect-src 'self' analytics.example.com");
    const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src"))!;
    expect(scriptSrc).not.toContain("analytics.example.com");
  });

  it("a disallowed external domain is not an allowed origin", () => {
    expect(isAllowedExternalDomain("https://evil.example.com/x.js", [], "https://rarehaul.store")).toBe(false);
    expect(isAllowedExternalDomain("https://rarehaul.store/theme.js", [], "https://rarehaul.store")).toBe(true);
    expect(isAllowedExternalDomain("https://analytics.example.com/pixel", ["analytics.example.com"], "https://rarehaul.store")).toBe(true);
    expect(isAllowedExternalDomain("https://sub.analytics.example.com/pixel", ["analytics.example.com"], "https://rarehaul.store")).toBe(true);
    // A relative URL resolves against the site origin, so it is same-origin.
    expect(isAllowedExternalDomain("/theme.js", [], "https://rarehaul.store")).toBe(true);
    expect(isAllowedExternalDomain("http://[::1", [], "https://rarehaul.store")).toBe(false);
  });
});
