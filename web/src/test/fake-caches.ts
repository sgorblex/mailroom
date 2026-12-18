/**
 * An in-memory `CacheStorage` (jsdom and Node have none), enough for the offline code: open,
 * keys, delete, match (on the URL alone), put, delete of an entry, keys of a cache.
 */
class FakeCache {
  readonly entries = new Map<string, Response>()

  private key(request: RequestInfo | URL): string {
    const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url
    return new URL(url, 'http://localhost').href
  }

  match(request: RequestInfo | URL): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(this.key(request))?.clone())
  }

  put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(this.key(request), response.clone())
    return Promise.resolve()
  }

  delete(request: RequestInfo | URL): Promise<boolean> {
    return Promise.resolve(this.entries.delete(this.key(request)))
  }

  keys(): Promise<Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)))
  }
}

export class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>()

  open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name)
    if (cache === undefined) {
      cache = new FakeCache()
      this.caches.set(name, cache)
    }
    return Promise.resolve(cache)
  }

  has(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.has(name))
  }

  delete(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.delete(name))
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.caches.keys()])
  }

  async match(request: RequestInfo | URL, options?: { cacheName?: string }): Promise<Response | undefined> {
    const names = options?.cacheName === undefined ? [...this.caches.keys()] : [options.cacheName]
    for (const name of names) {
      const found = await this.caches.get(name)?.match(request)
      if (found !== undefined) {
        return found
      }
    }
    return undefined
  }
}

/** Puts a fresh fake on `globalThis.caches`; returns it. */
export function fakeCaches(): FakeCacheStorage {
  const storage = new FakeCacheStorage()
  Object.defineProperty(globalThis, 'caches', { value: storage, configurable: true, writable: true })
  return storage
}

/** Takes the fake away again. */
export function dropFakeCaches(): void {
  Reflect.deleteProperty(globalThis, 'caches')
}
