import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { requestFailed, resetConnection } from '@/lib/connection.ts'

import { HtmlBody } from './html-body.tsx'

afterEach(() => {
  resetConnection()
  vi.unstubAllGlobals()
})

describe('HtmlBody offline', () => {
  it('shows the document this device kept, in a frame of its own, and says remote images were not kept', async () => {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url.endsWith('/html')
          ? new Response('<html><head></head><body>kept</body></html>', {
              headers: { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Mailroom-Offline': '1' },
            })
          : new Response(null, { status: 503 }),
      ),
    )
    vi.stubGlobal('fetch', fetch)
    act(() => {
      requestFailed(new TypeError('Failed to fetch'))
    })
    render(
      <HtmlBody
        messageRef="r1"
        subject="Hello"
        remoteImages={2}
        loadableRemoteImages={2}
        choice="message"
        canTrustSender
        onChoose={() => undefined}
        onNotHeld={() => undefined}
        original={false}
        onToggleOriginal={() => undefined}
      />,
    )
    const frame = await screen.findByTitle(/Hello/)
    expect(frame.getAttribute('src')).toBeNull()
    expect(frame.getAttribute('srcdoc')).toContain('<head><meta http-equiv="Content-Security-Policy"')
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-popups allow-popups-to-escape-sandbox')
    expect(screen.getByText(/2 remote images are not kept on this device/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /show/i })).toBeNull()
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith('/api/v1/mail/messages/r1/html', expect.anything())
    })
    // Kept light only: no dark background, no Original colours to switch.
    expect(frame.className).toContain('bg-white')
    expect(screen.queryByRole('button', { name: 'Original colours' })).toBeNull()
  })
})
