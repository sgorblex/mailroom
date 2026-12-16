import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { canHandleMailLinks } from '@/lib/mail-links.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { MailLinksForm } from './mail-links-form.tsx'

const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function stubRegister(register: (scheme: string, url: string) => void): ReturnType<typeof vi.fn> {
  const mock = vi.fn(register)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { registerProtocolHandler: mock }))
  return mock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('MailLinksForm', () => {
  it('asks the browser to open mailto links in a new message here', async () => {
    const register = stubRegister(() => undefined)
    expect(canHandleMailLinks()).toBe(true)
    renderSignedIn(<MailLinksForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Use Mailroom for email links' }))
    expect(register).toHaveBeenCalledWith('mailto', `${window.location.origin}/mail?compose=%s`)
    expect(await screen.findByRole('status')).toHaveTextContent(/confirm in its prompt/)
  })

  it('says so when the browser refuses', async () => {
    stubRegister(() => {
      throw new DOMException('refused', 'SecurityError')
    })
    renderSignedIn(<MailLinksForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Use Mailroom for email links' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your browser refused to open email links here.')
  })
})
