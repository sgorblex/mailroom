export const SUPPORTED_LANGUAGES = ['en', 'it'] as const
export type Language = (typeof SUPPORTED_LANGUAGES)[number]

/** English is the source language; Italian follows the browser when it asks for it. Kept apart
 * from i18next's setup so that the service worker words its notifications the same way. */
export function resolveLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split('-')[0]
    const found = SUPPORTED_LANGUAGES.find((language) => language === base)
    if (found !== undefined) {
      return found
    }
  }
  return 'en'
}
