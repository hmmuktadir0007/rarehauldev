/**
 * Translation interface — spec §8.5. The store has NO translation
 * provider connected: `NoTranslationProvider` is the default, and the
 * service never fabricates a translation — when no provider is
 * configured it returns the original text with `machineTranslated:
 * false` and `provider: null`, and the UI must say translation isn't
 * connected. A real provider is added later by implementing this
 * interface and registering it with the service (see
 * `setTranslationProvider` in @ecommerce/db/source-imports).
 */

export interface TranslationProvider {
  readonly id: string;
  translate(text: string, targetLang: "en" | "bn"): Promise<string>;
}

/** The default provider: reports that translation is not configured. */
export class NoTranslationProvider implements TranslationProvider {
  readonly id = "none";

  async translate(_text: string, _targetLang: "en" | "bn"): Promise<string> {
    throw new Error(
      "No translation provider is configured — add one in Settings → Import sources.",
    );
  }
}

export const noTranslationProvider = new NoTranslationProvider();
