import { ApiRequestError, parseJsonResponse } from '@/api/http.ts'
import { messageHtmlUrl } from '@/api/mail.ts'

/**
 * The fragment target of the server's dark document: its dark rules hold unless
 * `#mailroom-original:target` matches (`ORIGINAL_TARGET` in the API's `read.py`).
 */
const ORIGINAL_TARGETED = '#mailroom-original:target'

/** A kept document's policy, should its answer carry none: no script, inlined images only. */
const FALLBACK_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"

/** Directives a `<meta>` policy cannot carry: the frame's own `sandbox` attribute stands for them. */
const NOT_IN_META = ['sandbox', 'frame-ancestors', 'report-uri', 'report-to']

/** A kept HTML document as the server answered it: its text, its policy, and whether it is the
 * dark one. */
export interface KeptDocument {
  html: string
  policy: string | null
  dark: boolean
}

/**
 * The document as a sandboxed `srcdoc` frame shows it (`docs/requirements/offline.md`): the
 * worker does not answer a sandboxed frame's own requests, so the page reads the kept document
 * and hands it over. Its policy, which came as a header, goes in a `<meta>` at its head, and
 * the page's own policy, which a `srcdoc` document is under too, admits its two scripts by their
 * hashes. `original` shows a dark document in the message's own colours, as `#mailroom-original`
 * does to a framed one: the target there is always present, so the dark rules wait for nothing.
 */
export function srcdocOf(kept: KeptDocument, original: boolean): string {
  const directives = (kept.policy ?? FALLBACK_POLICY)
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive !== '' && !NOT_IN_META.includes(directive.split(/\s+/, 1)[0] ?? ''))
  const meta = `<meta http-equiv="Content-Security-Policy" content="${directives.join('; ').replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`
  const html = original && kept.dark ? kept.html.replaceAll(ORIGINAL_TARGETED, '#mailroom-original') : kept.html
  const head = html.indexOf('<head>')
  return head === -1 ? `${meta}${html}` : `${html.slice(0, head + 6)}${meta}${html.slice(head + 6)}`
}

/** The kept document of `ref` in one theme, else the refusal the worker answered with. */
async function keptIn(ref: string, dark: boolean, signal: AbortSignal): Promise<KeptDocument | ApiRequestError> {
  const response = await fetch(messageHtmlUrl(ref, false, dark).replace(/#.*$/, ''), { credentials: 'include', signal })
  if (!response.ok) {
    return new ApiRequestError(response.status, await parseJsonResponse(response), `Request failed (${String(response.status)})`)
  }
  return { html: await response.text(), policy: response.headers.get('Content-Security-Policy'), dark }
}

/**
 * The HTML document of `ref` this device kept, without remote images: the theme's own, else the
 * other one, should the theme have changed since the sync. Throws as the API would: the
 * worker's `not_kept`, when neither was kept.
 */
export async function keptDocument(ref: string, darkTheme: boolean, signal: AbortSignal): Promise<KeptDocument> {
  const theme = await keptIn(ref, darkTheme, signal)
  if (!(theme instanceof ApiRequestError)) {
    return theme
  }
  const other = await keptIn(ref, !darkTheme, signal)
  if (other instanceof ApiRequestError) {
    throw theme
  }
  return other
}
