import { z } from 'zod'

import { BAD_GATEWAY, deviceOffline, requestAnswered, requestFailed, requestQueued, requestServedKept, requestServedOffline, serverReached } from '@/lib/connection.ts'
import { KEPT_FIRST_HEADER, KEPT_HEADER, OFFLINE_HEADER, SEARCH_PATH } from '@/offline/policy.ts'
import { QUEUED_HEADER, queuedChange } from '@/offline/queue.ts'

import { getApiBaseUrl } from './api-base-url.ts'
import { ApiResponseValidationError, parseResponseBody } from './validate.ts'

export { ApiResponseValidationError }

export interface ApiJsonRequestOptions<T> {
  init?: RequestInit
  schema?: z.ZodType<T>
}

export class ApiRequestError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, body: unknown, message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.body = body
  }

  /** The API's name for the case (`{"detail": {"code": …}}`), for wording it in the UI. */
  get code(): string | undefined {
    const detail = errorDetail(this.body)
    if (typeof detail === 'object' && detail !== null && 'code' in detail) {
      return typeof detail.code === 'string' ? detail.code : undefined
    }
    return undefined
  }

  /** A field the refusal carries beside its code and message (`{"detail": {"messages": 3}}`). */
  field(name: string): unknown {
    const detail = errorDetail(this.body)
    return typeof detail === 'object' && detail !== null ? (detail as Record<string, unknown>)[name] : undefined
  }
}

function errorDetail(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'detail' in body ? body.detail : undefined
}

let sessionEndedListener: (() => void) | null = null

/**
 * Told when a request comes back 401: the session ended under the user (expired, signed out
 * elsewhere, password reset, user removed). The auth provider listens; a failed sign-in is not
 * a session ending, so `/auth/login` does not count.
 */
export function onSessionEnded(listener: (() => void) | null): void {
  sessionEndedListener = listener
}

/** A request outside `apiRequest` (a raw `fetch`) came back 401: the session ended. */
export function reportSessionEnded(): void {
  sessionEndedListener?.()
}

const LOGIN_PATH = '/api/v1/auth/login'

const MAX_RENDERABLE_ERROR_BODY_LENGTH = 300

/**
 * A plain-text error body only reaches the UI when it did not come from our API — a proxy or
 * gateway answering ahead of the backend. Those are HTML documents, so anything that looks like
 * one, or is far too long to be a message, degrades to the generic status text.
 */
function isRenderableErrorText(body: string): boolean {
  const trimmed = body.trim()
  return (
    trimmed !== '' && !trimmed.startsWith('<') && trimmed.length <= MAX_RENDERABLE_ERROR_BODY_LENGTH
  )
}

function formatErrorMessage(status: number, body: unknown): string {
  const fallback = `Request failed (${String(status)})`
  if (typeof body === 'string') {
    return isRenderableErrorText(body) ? body : fallback
  }
  const detail = errorDetail(body)
  if (typeof detail === 'string') {
    return detail
  }
  if (typeof detail === 'object' && detail !== null && 'message' in detail) {
    if (typeof detail.message === 'string') {
      return detail.message
    }
  }
  return fallback
}

/** A response's body: its JSON, else its text, else null when empty. */
export async function parseJsonResponse(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.trim() === '') {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

export function apiErrorMessage(error: unknown, fallbackMessage: string): string {
  if (error instanceof ApiRequestError || error instanceof ApiResponseValidationError) {
    return error.message
  }
  return fallbackMessage
}

/** The code of a change refused on this page for want of a connection: it never went out. */
export const NEEDS_CONNECTION = 'needs_connection'

const NEEDS_CONNECTION_TEXT = 'This needs a connection.'

/** Whether a service worker controls this page: what it answers is the app's own. */
function workerControls(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null
}

function needsConnection(): ApiRequestError {
  return new ApiRequestError(0, { detail: { code: NEEDS_CONNECTION, message: NEEDS_CONNECTION_TEXT } }, NEEDS_CONNECTION_TEXT)
}

/** A read's headers, asking the service worker for what this device kept first while the server
 * has not answered this page yet: the app opens on it without waiting on the network. Only where a
 * worker controls the page, so that no other server sees the header. */
function keptFirst(reading: boolean, headers: HeadersInit | undefined): HeadersInit | undefined {
  if (!reading || serverReached() || !workerControls()) {
    return headers
  }
  const asked = new Headers(headers)
  asked.set(KEPT_FIRST_HEADER, '1')
  return asked
}

async function apiRequest<T>(
  path: string,
  init: RequestInit,
  schema: z.ZodType<T> | undefined,
): Promise<T> {
  const reading = (init.method ?? 'GET') === 'GET'
  // Where the device has no connection, a change goes only to the service worker's queue of
  // actions done offline (`offline/queue.ts`), which takes the organize, tag, snooze and mute routes
  // while Offline mail is on; any other is refused at once, rather than failing on the way.
  // A search goes to the worker too, which searches the mail kept on this device (`offline/device-search.ts`).
  const queueable = !reading && workerControls() && (queuedChange(path) !== null || path === SEARCH_PATH)
  if (!reading && deviceOffline() && !queueable) {
    throw needsConnection()
  }
  let response: Response
  try {
    response = await fetch(`${getApiBaseUrl()}${path}`, { ...init, headers: keptFirst(reading, init.headers), credentials: 'include' })
  } catch (error) {
    requestFailed(error)
    if (!reading && deviceOffline()) {
      // The worker did not queue it (Offline mail is off): it never went.
      throw needsConnection()
    }
    throw error
  }
  if (response.headers.get(QUEUED_HEADER) === '1') {
    // The service worker queued the change until the server answers: its word is not known.
    requestQueued()
  } else if (response.headers.get(KEPT_HEADER) === '1') {
    // The service worker answered what this device kept while it asks the server: whether it can be
    // reached comes from the worker (`REACHED`), and the answer is read again once it is.
    requestServedKept()
  } else if (response.headers.get(OFFLINE_HEADER) === '1') {
    // The service worker answered from what this device kept: the server was not reached.
    requestServedOffline()
  } else if (response.status === BAD_GATEWAY) {
    requestFailed(new TypeError('Mailroom did not answer its proxy'))
  } else {
    requestAnswered()
  }
  const body = await parseJsonResponse(response)
  if (!response.ok) {
    if (response.status === 401 && path !== LOGIN_PATH) {
      reportSessionEnded()
    }
    throw new ApiRequestError(response.status, body, formatErrorMessage(response.status, body))
  }
  if (schema !== undefined) {
    return parseResponseBody(body, schema)
  }
  return body as T
}

export function apiGetJson<T>(path: string, options: ApiJsonRequestOptions<T> = {}): Promise<T> {
  const { init = {}, schema } = options
  return apiRequest(path, { method: 'GET', ...init }, schema)
}

/** POST a JSON body (or none); a 204 resolves to `null` unless a schema says otherwise. */
export function apiPostJson<T = null>(
  path: string,
  body?: unknown,
  options: ApiJsonRequestOptions<T> = {},
): Promise<T> {
  const { init = {}, schema } = options
  const headers = new Headers(init.headers)
  if (body !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  return apiRequest(
    path,
    {
      method: 'POST',
      ...init,
      headers,
      body: body === undefined ? null : JSON.stringify(body),
    },
    schema,
  )
}

/** POST a multipart form; the browser sets the `Content-Type`, with its boundary. */
export function apiPostForm<T>(path: string, form: FormData, options: ApiJsonRequestOptions<T> = {}): Promise<T> {
  const { init = {}, schema } = options
  return apiRequest(path, { method: 'POST', ...init, body: form }, schema)
}

/** PUT a JSON body, replacing the resource. */
export function apiPutJson<T>(
  path: string,
  body: unknown,
  options: ApiJsonRequestOptions<T> = {},
): Promise<T> {
  const { init = {}, schema } = options
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json')
  return apiRequest(path, { method: 'PUT', ...init, headers, body: JSON.stringify(body) }, schema)
}

/** DELETE; a 204 resolves to `null`. */
export function apiDelete(path: string, options: ApiJsonRequestOptions<null> = {}): Promise<null> {
  const { init = {} } = options
  return apiRequest(path, { method: 'DELETE', ...init }, undefined)
}

/** DELETE, with an answer to read. */
export function apiDeleteJson<T>(path: string, options: ApiJsonRequestOptions<T> = {}): Promise<T> {
  const { init = {}, schema } = options
  return apiRequest(path, { method: 'DELETE', ...init }, schema)
}

/** PATCH a JSON body: only the fields it carries change. */
export function apiPatchJson<T>(
  path: string,
  body: unknown,
  options: ApiJsonRequestOptions<T> = {},
): Promise<T> {
  const { init = {}, schema } = options
  const headers = new Headers(init.headers)
  headers.set('Content-Type', 'application/json')
  return apiRequest(path, { method: 'PATCH', ...init, headers, body: JSON.stringify(body) }, schema)
}

/** A field the API found wrong in what was sent: `path` inside it (`["imap", "port"]`). */
export interface RefusalIssue {
  path: (string | number)[]
  message: string
}

const issuesSchema = z.object({
  detail: z.object({
    issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })),
  }),
})

/** The per-field problems of a refused request, if the refusal carried any. */
export function refusalIssues(body: unknown): RefusalIssue[] {
  const parsed = issuesSchema.safeParse(body)
  return parsed.success ? parsed.data.detail.issues : []
}
