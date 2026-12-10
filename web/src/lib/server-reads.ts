import type { QueryClient } from '@tanstack/react-query'

/** How long a dropped read is still waited for: the server's own deadline for a mail call. */
const ABANDONED_MS = 30_000

interface Waiting {
  key: string
  start: () => void
}

/**
 * Reads that hold back what reaches the server. Dropping a request only stops the browser from
 * listening: the server still does the work, so reading a list again while it is being read (a
 * burst of live updates) piles up work nobody waits for, until it refuses the user's next call as
 * busy. Here a dropped read keeps its place until the server has answered it, and one dropped
 * before its turn is never sent.
 */
export class ServerReads {
  private readonly perKey: number
  private readonly total: number
  private readonly running: string[] = []
  private waiting: Waiting[] = []

  /** At most `perKey` reads of one key at once, and `total` in all. */
  constructor(perKey: number, total = Infinity) {
    this.perKey = perKey
    this.total = total
  }

  run<T>(key: string, read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const dropped = (): void => {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'))
      }
      if (signal.aborted) {
        dropped()
        return
      }
      const entry: Waiting = {
        key,
        start: () => {
          const request = new AbortController()
          let giveUp: ReturnType<typeof setTimeout> | undefined
          const abandon = (): void => {
            giveUp = setTimeout(() => {
              request.abort()
            }, ABANDONED_MS)
          }
          signal.removeEventListener('abort', leave)
          signal.addEventListener('abort', abandon, { once: true })
          this.running.push(key)
          void read(request.signal)
            .then(resolve, reject)
            .finally(() => {
              clearTimeout(giveUp)
              signal.removeEventListener('abort', abandon)
              this.running.splice(this.running.indexOf(key), 1)
              this.next()
            })
        },
      }
      const leave = (): void => {
        this.waiting = this.waiting.filter((each) => each !== entry)
      }
      signal.addEventListener('abort', dropped, { once: true })
      signal.addEventListener('abort', leave, { once: true })
      this.waiting.push(entry)
      this.next()
    })
  }

  /** Starts, in the order asked, every waiting read there is room for. */
  private next(): void {
    for (const entry of [...this.waiting]) {
      if (this.running.length >= this.total) {
        return
      }
      if (this.running.filter((key) => key === entry.key).length < this.perKey) {
        this.waiting = this.waiting.filter((each) => each !== entry)
        entry.start()
      }
    }
  }
}

/** One `ServerReads` for each query client, made on first use. */
export function serverReadsOf(perKey: number, total?: number): (client: QueryClient) => ServerReads {
  const each = new WeakMap<QueryClient, ServerReads>()
  return (client) => {
    let reads = each.get(client)
    if (reads === undefined) {
      reads = new ServerReads(perKey, total)
      each.set(client, reads)
    }
    return reads
  }
}
