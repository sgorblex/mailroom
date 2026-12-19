import { afterEach, describe, expect, it, vi } from 'vitest'

import { answerWithin, isAppPath, isReplaced, isTakeOver, replacedShells, REPLACED, shellAnswer, shellCache, TAKE_OVER, type Shell } from './shell.ts'

const shell: Shell = { version: 'abc', files: ['/index.html', '/assets/index-1.js', '/icon-192.png'] }
const origin = 'https://mail.example'
const url = (path: string): URL => new URL(path, origin)

describe('isAppPath', () => {
  it('takes the pages of the app', () => {
    for (const path of ['/', '/mail', '/mail/compose', '/settings/tags']) {
      expect(isAppPath(path)).toBe(true)
    }
  })

  it('leaves out what the server answers and the files', () => {
    for (const path of ['/api', '/api/v1/auth/me', '/mcp', '/oauth/authorize', '/.well-known/openid-configuration', '/sw.js', '/robots.txt', '/assets/x.js']) {
      expect(isAppPath(path)).toBe(false)
    }
  })
})

describe('shellAnswer', () => {
  it('answers a navigation to a page with the app page', () => {
    expect(shellAnswer(shell, url('/mail?account=1'), origin, true)).toBe('page')
    expect(shellAnswer(shell, url('/api/v1/mail/messages/1/parts/2'), origin, true)).toBeNull()
  })

  it('answers the kept files only, as listed', () => {
    expect(shellAnswer(shell, url('/assets/index-1.js'), origin, false)).toBe('file')
    expect(shellAnswer(shell, url('/assets/index-2.js'), origin, false)).toBeNull()
    expect(shellAnswer(shell, url('/assets/index-1.js?x=1'), origin, false)).toBeNull()
    expect(shellAnswer(shell, url('/api/v1/version'), origin, false)).toBeNull()
  })

  it('answers nothing of another origin, nor in development', () => {
    expect(shellAnswer(shell, new URL('https://elsewhere.example/assets/index-1.js'), origin, false)).toBeNull()
    expect(shellAnswer({ version: 'dev', files: [] }, url('/mail'), origin, true)).toBeNull()
  })
})

describe('replacedShells', () => {
  it('drops the other versions only', () => {
    expect(shellCache(shell)).toBe('mailroom-shell-abc')
    expect(replacedShells(['mailroom-shell-old', 'mailroom-shell-abc', 'mailroom-push-choices'], shell)).toEqual(['mailroom-shell-old'])
  })
})

describe('messages', () => {
  it('knows its own', () => {
    expect(isTakeOver({ type: TAKE_OVER })).toBe(true)
    expect(isReplaced({ type: REPLACED })).toBe(true)
    expect(isTakeOver({ type: REPLACED })).toBe(false)
    expect(isReplaced(null)).toBe(false)
  })
})

describe('answerWithin', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('gives the answer that comes in time', async () => {
    await expect(answerWithin(Promise.resolve('page'), 3000, true)).resolves.toBe('page')
  })

  it('gives null once the wait is over, the answer still coming', async () => {
    vi.useFakeTimers()
    const waited = answerWithin(new Promise<string>(() => undefined), 3000, true)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(waited).resolves.toBeNull()
  })

  it('gives null at once where the device is offline', async () => {
    await expect(answerWithin(new Promise<string>(() => undefined), 3000, false)).resolves.toBeNull()
  })

  it('fails as the answer does within the wait', async () => {
    await expect(answerWithin(Promise.reject(new TypeError('Failed to fetch')), 3000, true)).rejects.toThrow(TypeError)
  })
})
