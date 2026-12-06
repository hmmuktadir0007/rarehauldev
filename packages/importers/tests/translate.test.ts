/**
 * Translation interface — spec §8.5. No provider is connected: the
 * default provider reports not-configured, and the service must never
 * fabricate a translation.
 */
import { describe, it, expect } from "vitest";
import { NoTranslationProvider, noTranslationProvider } from "../src/translate";

describe("NoTranslationProvider", () => {
  it("has the id 'none'", () => {
    expect(noTranslationProvider.id).toBe("none");
    expect(new NoTranslationProvider().id).toBe("none");
  });

  it("refuses to translate and says no provider is configured", async () => {
    await expect(noTranslationProvider.translate("Hello", "bn")).rejects.toThrow(
      /No translation provider is configured/,
    );
  });
});
