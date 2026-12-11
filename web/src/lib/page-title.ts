import { useEffect } from 'react'

import i18n from '@/i18n/i18n.ts'

/** The instance's label (`[STAGING]`), and the name of each page shown: one, but as a page gives way to another. */
let label: string | null = null
const pages = new Map<symbol, string>()

function write(): void {
  const page = [...pages.values()].at(-1)
  const title = [...(page === undefined ? [] : [page]), i18n.t('appName')].join(' · ')
  document.title = label === null ? title : `[${label}] ${title}`
}

/**
 * Names the page shown in the tab's title, so that tabs, the history and a screen reader tell the
 * pages apart (WCAG 2.4.2): `parts`, the narrowest first, then the app ("Inbox · dev · Mailroom").
 * `null` while the page has no name yet, or where a page within it names itself.
 */
export function usePageTitle(...parts: (string | null)[]): void {
  const page = parts.includes(null) ? null : parts.join(' · ')
  useEffect(() => {
    if (page === null) {
      return undefined
    }
    const key = Symbol(page)
    pages.set(key, page)
    write()
    return () => {
      pages.delete(key)
      write()
    }
  }, [page])
}

/** Puts `name` in brackets before the title, whatever the page; `null` for none. */
export function useTitleLabel(name: string | null): void {
  useEffect(() => {
    if (name === null) {
      return undefined
    }
    label = name
    write()
    return () => {
      label = null
      write()
    }
  }, [name])
}
