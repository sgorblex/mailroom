import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import enCommon from '@/locales/en/common.json'
import itCommon from '@/locales/it/common.json'

import { resolveLanguage, SUPPORTED_LANGUAGES } from './language.ts'

export { resolveLanguage, SUPPORTED_LANGUAGES }

export const i18nReady: Promise<unknown> = i18n.use(initReactI18next).init({
  lng: resolveLanguage(typeof navigator === 'undefined' ? [] : navigator.languages),
  fallbackLng: 'en',
  supportedLngs: [...SUPPORTED_LANGUAGES],
  ns: ['common'],
  defaultNS: 'common',
  // A feature's namespace (added when its screens load) still reaches the shared strings.
  fallbackNS: 'common',
  resources: {
    en: { common: enCommon },
    it: { common: itCommon },
  },
  interpolation: {
    // React escapes on render.
    escapeValue: false,
  },
})

i18n.on('languageChanged', (language: string) => {
  document.documentElement.lang = language
})

export default i18n
