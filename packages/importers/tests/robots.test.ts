/**
 * robots.txt parsing — spec §8.1. Named-agent sections beat the
 * wildcard section; longest matching rule wins; Allow beats Disallow
 * on a tie.
 */
import { describe, it, expect } from "vitest";
import { isAllowedByRobotsTxt } from "../src/robots";

const UA = "RarehaulBot/1.0 (+hello@rarehaul.store)";

describe("isAllowedByRobotsTxt", () => {
  it("allows everything when there are no rules for us", () => {
    expect(isAllowedByRobotsTxt("User-agent: Googlebot\nDisallow: /", UA, "/products/1")).toBe(true);
    expect(isAllowedByRobotsTxt("", UA, "/anything")).toBe(true);
  });

  it("honours a wildcard disallow", () => {
    const txt = "User-agent: *\nDisallow: /private/\n";
    expect(isAllowedByRobotsTxt(txt, UA, "/private/page")).toBe(false);
    expect(isAllowedByRobotsTxt(txt, UA, "/products/1")).toBe(true);
  });

  it("honours a named-agent section over the wildcard section", () => {
    const txt = [
      "User-agent: *",
      "Disallow: /",
      "",
      "User-agent: RarehaulBot",
      "Disallow: /admin/",
      "",
    ].join("\n");
    expect(isAllowedByRobotsTxt(txt, UA, "/products/1")).toBe(true);
    expect(isAllowedByRobotsTxt(txt, UA, "/admin/settings")).toBe(false);
  });

  it("matches the agent token case-insensitively", () => {
    const txt = "User-agent: rarehaulbot\nDisallow: /products/\n";
    expect(isAllowedByRobotsTxt(txt, UA, "/products/tee")).toBe(false);
  });

  it("empty Disallow means allow all", () => {
    expect(isAllowedByRobotsTxt("User-agent: *\nDisallow:\n", UA, "/x")).toBe(true);
  });

  it("supports * wildcards and $ end anchors", () => {
    const txt = "User-agent: *\nDisallow: /*?sort=\nDisallow: /checkout$\n";
    expect(isAllowedByRobotsTxt(txt, UA, "/products?sort=price")).toBe(false);
    expect(isAllowedByRobotsTxt(txt, UA, "/products")).toBe(true);
    expect(isAllowedByRobotsTxt(txt, UA, "/checkout")).toBe(false);
    expect(isAllowedByRobotsTxt(txt, UA, "/checkout/confirm")).toBe(true);
  });

  it("longest matching rule wins; Allow beats Disallow on a tie", () => {
    const txt = [
      "User-agent: *",
      "Disallow: /products/",
      "Allow: /products/public/",
      "",
    ].join("\n");
    expect(isAllowedByRobotsTxt(txt, UA, "/products/public/tee")).toBe(true);
    expect(isAllowedByRobotsTxt(txt, UA, "/products/hidden")).toBe(false);
    const tie = "User-agent: *\nDisallow: /a\nAllow: /a\n";
    expect(isAllowedByRobotsTxt(tie, UA, "/a")).toBe(true);
  });

  it("ignores comments and unrelated fields", () => {
    const txt = "# comment\nUser-agent: * # inline\nSitemap: https://example.com/sitemap.xml\nDisallow: /no/\n";
    expect(isAllowedByRobotsTxt(txt, UA, "/no/1")).toBe(false);
    expect(isAllowedByRobotsTxt(txt, UA, "/yes")).toBe(true);
  });
});
