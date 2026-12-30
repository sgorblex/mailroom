import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TAKE_OVER } from '@/sw/shell.ts'

import { reloadToNewest } from './app-update.ts'

class FakeWorker extends EventTarget {
  state = 'installing'
  readonly postMessage = vi.fn()

  become(state: string): void {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

interface FakeRegistration {
  installing: FakeWorker | null
  waiting: FakeWorker | null
  update: () => Promise<void>
}

const reload = vi.fn()
let container: EventTarget & { getRegistration?: () => Promise<FakeRegistration | undefined> }

function register(registration: FakeRegistration | undefined): void {
  container.getRegistration = () => Promise.resolve(registration)
}

beforeEach(() => {
  container = new EventTarget()
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('location', { reload })
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  reload.mockReset()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('reloadToNewest', () => {
  it('installs the new version, hands over to it and only then loads the page again', async () => {
    const worker = new FakeWorker()
    const registration: FakeRegistration = {
      installing: null,
      waiting: null,
      update: () => {
        registration.installing = worker
        return Promise.resolve()
      },
    }
    register(registration)
    const done = reloadToNewest()
    await vi.waitFor(() => { expect(registration.installing).toBe(worker); })
    expect(worker.postMessage).not.toHaveBeenCalled()

    registration.installing = null
    registration.waiting = worker
    worker.become('installed')
    await done
    expect(worker.postMessage).toHaveBeenCalledWith({ type: TAKE_OVER })
    expect(reload).not.toHaveBeenCalled()

    container.dispatchEvent(new Event('controllerchange'))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('hands over to a version already waiting when the server does not answer', async () => {
    const worker = new FakeWorker()
    worker.state = 'installed'
    register({ installing: null, waiting: worker, update: () => Promise.reject(new TypeError('Failed to fetch')) })
    await reloadToNewest()
    expect(worker.postMessage).toHaveBeenCalledWith({ type: TAKE_OVER })
  })

  it('just loads the page again without a new version', async () => {
    register({ installing: null, waiting: null, update: () => Promise.resolve() })
    await reloadToNewest()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('just loads the page again without a service worker', async () => {
    register(undefined)
    await reloadToNewest()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('just loads the page again when the new version fails to install', async () => {
    const worker = new FakeWorker()
    const registration: FakeRegistration = { installing: worker, waiting: null, update: () => Promise.resolve() }
    register(registration)
    const done = reloadToNewest()
    registration.installing = null
    worker.become('redundant')
    await done
    expect(reload).toHaveBeenCalledOnce()
  })

  it('just loads the page again when the new version takes too long', async () => {
    const abort = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(abort.signal)
    register({ installing: new FakeWorker(), waiting: null, update: () => Promise.resolve() })
    const done = reloadToNewest()
    await vi.waitFor(() => { expect(timeout).toHaveBeenCalled(); })
    abort.abort()
    await done
    expect(reload).toHaveBeenCalledOnce()
  })
})
