import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { captureInstallPrompt } from '@/app-cards/install-prompt.ts'
import { AuthProvider } from '@/auth/auth-provider.tsx'
import { ClearOnSignOut } from '@/auth/clear-on-sign-out.ts'
import { DeviceZoneSync } from '@/auth/device-zone-sync.ts'
import { preloadMailOpening } from '@/auth/opening.ts'
import { OpeningSync } from '@/auth/opening-sync.tsx'
import i18n, { i18nReady } from '@/i18n/i18n.ts'
import { createQueryClient } from '@/lib/query-client.ts'
import { OfflineMailSync } from '@/offline/offline-mail-sync.tsx'
import { ServiceWorkerSync } from '@/push/service-worker-sync.tsx'
import { router } from '@/router.tsx'
import { LookSync } from '@/theme/look-sync.tsx'
import { startLook } from '@/theme/look.ts'
import '@fontsource-variable/figtree'
import './index.css'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('Missing root element with id "root".')
}

// This browser's copy of the user's look, before anything renders: no flash of the wrong theme.
startLook()

// The browser may offer to install the app before anything renders.
captureInstallPrompt()

// The mail screen's code, fetched alongside /me when this load opens on it rather than after.
preloadMailOpening(window.location.pathname)

const queryClient = createQueryClient()

/** A notification's page, opened by the service worker in this window (a path of the app's). */
const openPage = (url: string): void => {
  router.history.push(url)
}

void i18nReady.then(() => {
  createRoot(rootElement).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <ClearOnSignOut />
            <LookSync />
            <DeviceZoneSync />
            <OpeningSync />
            <ServiceWorkerSync navigate={openPage} />
            <OfflineMailSync />
            <RouterProvider router={router} />
          </AuthProvider>
        </QueryClientProvider>
      </I18nextProvider>
    </StrictMode>,
  )
})
