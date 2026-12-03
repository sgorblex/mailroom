import { useEffect, useLayoutEffect, useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import { OutdatedPage } from '@/components/build-info.tsx'
import { shortSha } from '@/lib/build-version.ts'
import { bannerEnv, showStagingHead } from '@/lib/deploy-env.ts'
import { useServerVersion } from '@/lib/use-server-version.ts'

/** A bar over every page, signed in or not, on an instance that is not production, and the
 * environment before the tab's title, with staging's favicon, manifest and app title in the head
 * (an install there is "Mailroom staging", its icon banded in the banner's amber). Read once from
 * the API, so one image serves every environment; production, and an API that does not answer,
 * keep index.html's. It names the server's version and commit, and says when the page open is an
 * older build than that (a reload gets the new one). It stays at the top of the window as the page scrolls, and its height is
 * `--deploy-banner` (0 without it), which whatever else sticks to the top sits under. */
export function DeployBanner(): ReactElement | null {
  const { t } = useTranslation()
  const server = useServerVersion()
  const env = server === null ? null : bannerEnv(server.deploy_env)

  useEffect(() => (env === null ? undefined : showStagingHead()), [env])

  const label = env === null ? null : env.toUpperCase()
  useEffect(() => {
    if (label === null) return
    const before = document.title
    document.title = `[${label}] ${before}`
    return () => {
      document.title = before
    }
  }, [label])

  // Measured, not assumed: a narrow phone wraps the text onto two lines.
  const bar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = bar.current
    if (element === null) return
    const root = document.documentElement
    const measure = (): void => {
      root.style.setProperty('--deploy-banner', `${String(element.offsetHeight)}px`)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      root.style.removeProperty('--deploy-banner')
    }
  }, [label])

  if (label === null) return null
  // Above the shell's header and the mail panes (z-30), below menus, toasts (z-50) and dialogs
  // (the top layer); over the notch or status bar when the page reaches under it.
  return (
    <div
      ref={bar}
      role="note"
      className="sticky top-0 z-40 bg-amber-500 px-3 pt-[calc(0.125rem+env(safe-area-inset-top))] pb-0.5 text-center text-xs font-semibold tracking-wide text-black"
    >
      {t('deployBanner.text', { env: label })}
      {server !== null && (
        <>
          {' · '}
          <span className="whitespace-nowrap">
            {server.git_sha === '' ? server.version : `${server.version} · ${shortSha(server.git_sha)}`}
          </span>
          <OutdatedPage server={server} className="ml-2" />
        </>
      )}
    </div>
  )
}
