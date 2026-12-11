import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { usePageTitle, useTitleLabel } from './page-title.ts'

function Page({ parts }: { parts: (string | null)[] }): null {
  usePageTitle(...parts)
  return null
}

function Label({ name }: { name: string | null }): null {
  useTitleLabel(name)
  return null
}

describe('usePageTitle', () => {
  it('names the page shown, then the app, and the app alone once it is gone', () => {
    const { rerender, unmount } = render(<Page parts={['Inbox', 'work']} />)
    expect(document.title).toBe('Inbox · work · Mailroom')
    rerender(<Page parts={['Archive', 'work']} />)
    expect(document.title).toBe('Archive · work · Mailroom')
    unmount()
    expect(document.title).toBe('Mailroom')
  })

  it('leaves the name to a page within one that gives none', () => {
    render(
      <>
        <Page parts={[null]} />
        <Page parts={['Appearance', 'Settings']} />
        <Page parts={[null]} />
      </>,
    )
    expect(document.title).toBe('Appearance · Settings · Mailroom')
  })

  it("keeps an instance's label before it, whichever comes first", () => {
    const { rerender } = render(<Label name="STAGING" />)
    expect(document.title).toBe('[STAGING] Mailroom')
    rerender(
      <>
        <Label name="STAGING" />
        <Page parts={['Filters']} />
      </>,
    )
    expect(document.title).toBe('[STAGING] Filters · Mailroom')
    rerender(
      <>
        <Label name={null} />
        <Page parts={['Filters']} />
      </>,
    )
    expect(document.title).toBe('Filters · Mailroom')
  })
})
