import { describe, expect, it } from "vitest";
import { sanitizeRichText } from "../src/sanitize";

describe("sanitizeRichText (allow-list HTML, §6.1)", () => {
  it("keeps allowed formatting", () => {
    const out = sanitizeRichText("<p>Hello <strong>world</strong> and <em>friends</em></p><ul><li>one</li><li>two</li></ul>");
    expect(out).toBe("<p>Hello <strong>world</strong> and <em>friends</em></p><ul><li>one</li><li>two</li></ul>");
  });

  it("strips script/style/iframe and their content", () => {
    const out = sanitizeRichText("<p>Safe</p><script>alert('xss')</script><style>.x{}</style><iframe src='https://evil.example'></iframe>");
    expect(out).toBe("<p>Safe</p>");
  });

  it("drops event handlers, style attributes and disallowed tags but keeps text", () => {
    const out = sanitizeRichText('<p onclick="steal()" style="color:red">Click <span>me</span></p><div>block</div>');
    expect(out).toBe("<p>Click me</p>block");
  });

  it("keeps safe links, drops javascript: links, adds rel=noopener for _blank", () => {
    const out = sanitizeRichText(
      '<a href="https://rarehaul.store" target="_blank">store</a> <a href="javascript:alert(1)">evil</a> <a href="/products/x">local</a>'
    );
    expect(out).toBe(
      '<a href="https://rarehaul.store" target="_blank" rel="noopener">store</a> <a>evil</a> <a href="/products/x">local</a>'
    );
  });

  it("escapes text and closes unclosed tags", () => {
    expect(sanitizeRichText("<p>5 < 6 & 7 > 3")).toBe("<p>5 &lt; 6 &amp; 7 &gt; 3</p>");
    expect(sanitizeRichText("<p><strong>bold")).toBe("<p><strong>bold</strong></p>");
  });

  it("drops img tags with onerror payloads", () => {
    const out = sanitizeRichText('<img src="x" onerror="alert(1)"><p>after</p>');
    expect(out).toBe("<p>after</p>");
  });
});
