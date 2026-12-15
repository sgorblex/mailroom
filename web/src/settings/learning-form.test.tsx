import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { expectNoAxeViolations } from '@/test/axe.ts'
import { renderSignedIn } from '@/test/signed-in.tsx'

import { LearningForm } from './learning-form.tsx'

const PATH = '/api/v1/auth/me/learning'
const ALICE = { username: 'alice', is_admin: false, time_zone: null, mark_read_subfolders: true, index_max_age_days: null, conversations: true, undo_send_seconds: 10 }

function stubApi(status = 200): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((_path: string, init?: RequestInit) => {
    if (status !== 200) {
      return Promise.resolve(new Response('{"detail":"Server error"}', { status }))
    }
    if (init?.method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    const learning = JSON.parse(init?.body as string) as Record<string, boolean>
    return Promise.resolve(new Response(JSON.stringify({ ...ALICE, ...learning }), { status: 200 }))
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LearningForm', () => {
  it('learns from the triage alone by default, and saves the choices picked', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<LearningForm />, ALICE)
    const triage = screen.getByRole('checkbox', { name: 'Learn from my triage' })
    const agents = screen.getByRole('checkbox', { name: "Learn from agents' actions" })
    expect(triage).toBeChecked()
    expect(agents).not.toBeChecked()
    expect(triage).toHaveAccessibleDescription(/never the subject or the text/)
    await expectNoAxeViolations(document.body)

    await userEvent.click(triage)
    await userEvent.click(agents)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Saved.')
    expect(fetchMock).toHaveBeenCalledWith(
      PATH,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ learn_from_triage: false, learn_from_agents: true }) }),
    )
  })

  it('starts from the saved choices', () => {
    stubApi()
    renderSignedIn(<LearningForm />, { ...ALICE, learn_from_triage: false, learn_from_agents: true })
    expect(screen.getByRole('checkbox', { name: 'Learn from my triage' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: "Learn from agents' actions" })).toBeChecked()
  })

  it('forgets what was learned once confirmed', async () => {
    const fetchMock = stubApi()
    renderSignedIn(<LearningForm />, ALICE)

    await userEvent.click(screen.getByRole('button', { name: 'Forget what was learned' }))
    expect(screen.getByText('Forget everything learned from your triage?')).toBeInTheDocument()
    // Cancel takes focus: Enter backs out.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(fetchMock).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Forget' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Forgotten.')
    expect(fetchMock).toHaveBeenCalledWith(PATH, expect.objectContaining({ method: 'DELETE' }))
  })

  it('says when the choices could not be saved', async () => {
    stubApi(500)
    renderSignedIn(<LearningForm />, ALICE)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
