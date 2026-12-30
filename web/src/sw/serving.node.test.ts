/// <reference types="node" />
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const conf = readFileSync(path.resolve(import.meta.dirname, '../../nginx-default.conf'), 'utf8')

/** The `add_header` lines of `text`. */
function headers(text: string): string[] {
  return [...text.matchAll(/^\s*add_header (.+);$/gm)].map(([, header = '']) => header)
}

/** The server's own, outside its locations. */
const serverHeaders = (): string[] => headers(conf.replace(/^\s*location [^{]*\{[^}]*\}/gm, ''))

describe('the service worker as nginx serves it', () => {
  const location = /location = \/sw\.js \{[^}]*\}/.exec(conf)?.[0] ?? ''

  it('is fetched whole on every update check, at the root, where it may control the whole origin', () => {
    expect(location).toContain('add_header Cache-Control "no-cache";')
    expect(location).toContain('etag off;')
    expect(location).toContain('if_modified_since off;')
    expect(location).toContain('try_files $uri =404;')
    expect(location).not.toContain('Service-Worker-Allowed')
  })

  it("repeats every header of the server's, which its own header would drop", () => {
    const server = serverHeaders()
    expect(server.length).toBeGreaterThan(0)
    expect(headers(location)).toEqual(['Cache-Control "no-cache"', ...server])
  })
})

describe('the page as nginx serves it', () => {
  const location = /location = \/index\.html \{[^}]*\}/.exec(conf)?.[0] ?? ''

  it('is fetched whole on every load, never confirmed by a time or ETag the next build repeats', () => {
    expect(location).toContain('add_header Cache-Control "no-cache";')
    expect(location).toContain('etag off;')
    expect(location).toContain('if_modified_since off;')
  })

  it("repeats every header of the server's, which its own header would drop", () => {
    expect(headers(location)).toEqual(['Cache-Control "no-cache"', ...serverHeaders()])
  })
})
