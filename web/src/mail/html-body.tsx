import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'

import { ApiRequestError } from '@/api/http.ts'
import { IMAGES_NOT_HELD, addRemoteSender, checkMessageHtml, messageHtmlUrl, type RemoteRequest } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { useConnection } from '@/lib/connection.ts'
import { useLoad } from '@/lib/use-load.ts'
import { cn } from '@/lib/utils.ts'
import { keptDocument, srcdocOf, type KeptDocument } from '@/offline/kept-html.ts'
import { useDark } from '@/theme/use-dark.ts'

import { MAIL_NS } from './i18n.ts'
import { mailErrorMessage } from './messages.ts'

/**
 * The sandbox of the HTML view: links may open a new top-level context, and the document runs the
 * two scripts its CSP admits by hash, which tell the frame its height (`useFrameHeight`) and place
 * the larger inlined images. Never
 * `allow-same-origin`: the message keeps an opaque origin, out of reach of the app.
 */
export const HTML_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox'

/** Taller than any message: a height past it is not believed. */
const MAX_FRAME_HEIGHT = 1_000_000

/**
 * The height the document in `frame` says it has, `null` until it says: only a message from that
 * very frame counts, and only a sane number.
 */
function useFrameHeight(frame: HTMLIFrameElement | null): number | null {
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    if (frame === null) {
      return
    }
    const shown = frame
    function onMessage(event: MessageEvent<unknown>): void {
      if (event.source !== shown.contentWindow) {
        return
      }
      const data = event.data
      const value = typeof data === 'object' && data !== null && 'mailroomHeight' in data ? data.mailroomHeight : null
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        setHeight(Math.min(Math.ceil(value), MAX_FRAME_HEIGHT))
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
    }
  }, [frame])
  return height
}

/**
 * Whether remote images are shown: `blocked`, for this `message` only (the choice dies with the
 * message view), or for its `sender`, whom the reader chose to remember just now; both asked in
 * this tab. `trusted`: the message's read says its sender is remembered, which the server checks
 * again as it serves the document (it may have been forgotten since, elsewhere). `held`: the read
 * says Mailroom has them all already, so that showing them tells the sender nothing; checked again too.
 */
export type RemoteChoice = 'blocked' | 'message' | 'sender' | 'trusted' | 'held'

const REQUESTS: Record<RemoteChoice, RemoteRequest> = { blocked: false, message: true, sender: true, trusted: 'sender', held: 'held' }

const SHOWN: Record<Exclude<RemoteChoice, 'blocked'>, string> = {
  message: 'message.remoteShown',
  sender: 'message.remoteShownSender',
  trusted: 'message.remoteShownSender',
  held: 'message.remoteShownHeld',
}

/**
 * The API's standalone, sanitised HTML document in a sandboxed iframe, framed once its check
 * answered: a refusal is worded here, never shown inside the frame. Remote images stay
 * blocked until the reader asks, for this message or, when `canTrustSender` (DMARC passed for its
 * one From), always for its sender; the server checks that again before it remembers one. In a
 * dark theme the frame shows the server's `dark` document, unless the reader asks for the original
 * colours, a choice the message view keeps while the message is open: the same document, which
 * the frame's URL fragment switches without a request or a reload. The toggle shows only beside a
 * framed dark document, and a check marks it pressed, which a dark theme's secondary alone hardly
 * tells from outline, on one row with the message view's own `tools` (its Text and HTML switch).
 * The frame is as tall as its document says it is, so the message scrolls with the page around it,
 * never on its own; off the desktop layout it takes the whole width. Offline, the frame shows the
 * document this device kept (`keptDocument`), without its remote images, which are never kept.
 */
export function HtmlBody({
  messageRef,
  subject,
  remoteImages,
  loadableRemoteImages,
  choice,
  canTrustSender,
  onChoose,
  onNotHeld,
  original,
  onToggleOriginal,
  tools,
}: {
  messageRef: string
  subject: string
  remoteImages: number
  /** Of those, the ones `remote` shows: no button to show them when there are none. */
  loadableRemoteImages: number
  choice: RemoteChoice
  canTrustSender: boolean
  onChoose: (choice: RemoteChoice) => void
  /** Mailroom no longer has every image of a `held` message: they are blocked from now on. Stable. */
  onNotHeld: () => void
  /** The reader asked for the message's own colours: kept by the message view, as `choice` is. */
  original: boolean
  onToggleOriginal: () => void
  /** Shown first on the row of the Original colours toggle. */
  tools?: ReactNode
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null)
  const height = useFrameHeight(frame)
  const remote = choice !== 'blocked'
  const request = REQUESTS[choice]
  const darkTheme = useDark()
  const [trusting, setTrusting] = useState(false)
  const [trustFailure, setTrustFailure] = useState<string | null>(null)
  const offline = useConnection() === 'offline'
  // A kept document is read again for the theme; a served one keeps its frame, which switches
  // themes with its fragment.
  const keptDark = offline && darkTheme
  const check = useCallback(
    async (signal: AbortSignal): Promise<{ remote: RemoteRequest; kept: KeptDocument | null }> => {
      if (offline) {
        return { remote: false, kept: await keptDocument(messageRef, keptDark, signal) }
      }
      try {
        await checkMessageHtml(messageRef, request, signal)
      } catch (error) {
        if (!(error instanceof ApiRequestError && error.code === IMAGES_NOT_HELD)) {
          throw error
        }
        onNotHeld()
        await checkMessageHtml(messageRef, false, signal)
        return { remote: false, kept: null }
      }
      return { remote: request, kept: null }
    },
    [messageRef, request, offline, keptDark, onNotHeld],
  )
  const { state, retry } = useLoad(check, (error) => mailErrorMessage(t, error, t('message.htmlFailed')))
  const kept = state.kind === 'loaded' ? state.value.kept : null
  // The colours switch without reading it again, though the frame loads the new document.
  const srcdoc = useMemo(() => (kept === null ? null : srcdocOf(kept, original)), [kept, original])

  async function trustSender(): Promise<void> {
    setTrusting(true)
    setTrustFailure(null)
    try {
      await addRemoteSender(messageRef)
      onChoose('sender')
    } catch (error) {
      setTrustFailure(
        error instanceof ApiRequestError && error.code === 'sender_not_verified'
          ? t('message.senderNotVerified')
          : mailErrorMessage(t, error, t('message.trustSenderFailed')),
      )
    } finally {
      setTrusting(false)
    }
  }

  return (
    <section aria-label={t('message.body')} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-start gap-2 empty:hidden">
        {tools}
        {/* Only beside a dark document in the frame: next to an error or a light one it does nothing. */}
        {state.kind === 'loaded' && darkTheme && (state.value.kept?.dark ?? true) && (
          <Button
            variant={original ? 'secondary' : 'outline'}
            size="xs"
            className="self-start"
            aria-pressed={original}
            onClick={() => {
              onToggleOriginal()
            }}
          >
            {original && <Check aria-hidden="true" />}
            {t('message.originalColours')}
          </Button>
        )}
      </div>
      {/* Offline, none of them shows, as none is kept: even those `remote` would load. */}
      {remoteImages > 0 && offline && (
        <p className="text-xs text-muted-foreground">{t('message.remoteNotKept', { count: remoteImages })}</p>
      )}
      {remoteImages > 0 && !remote && !offline && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
          <p className="mr-auto text-muted-foreground">{t('message.remoteBlocked', { count: remoteImages })}</p>
          {loadableRemoteImages > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onChoose('message')
              }}
            >
              {t('message.showRemote')}
            </Button>
          )}
          {loadableRemoteImages > 0 && canTrustSender && (
            <Button
              variant="outline"
              size="sm"
              className="aria-disabled:opacity-50"
              aria-disabled={trusting}
              onClick={() => {
                if (!trusting) {
                  void trustSender()
                }
              }}
            >
              {t('message.trustSender')}
            </Button>
          )}
          {trustFailure !== null && (
            <p role="alert" className="basis-full text-destructive">
              {trustFailure}
            </p>
          )}
        </div>
      )}
      {remote && loadableRemoteImages > 0 && !offline && (
        <p className="text-xs text-muted-foreground">
          {t(SHOWN[choice], { count: loadableRemoteImages })}
        </p>
      )}
      {state.kind === 'loading' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('message.htmlLoading')}
        </p>
      )}
      {state.kind === 'failed' && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm">
            {state.message}
          </p>
          <Button variant="outline" size="sm" onClick={retry}>
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {state.kind === 'loaded' && (
        <iframe
          ref={setFrame}
          title={t('message.htmlTitle', { subject: subject === '' ? t('message.noSubject') : subject })}
          {...(srcdoc === null ? { src: messageHtmlUrl(messageRef, state.value.remote, darkTheme, original) } : { srcDoc: srcdoc })}
          sandbox={HTML_SANDBOX}
          referrerPolicy="no-referrer"
          style={height === null ? undefined : { height }}
          className={cn(
            'w-full rounded-md border not-desktop:-mx-3 not-desktop:w-[calc(100%+1.5rem)] not-desktop:max-w-none not-desktop:rounded-none not-desktop:border-x-0',
            height === null && 'h-40',
            (state.value.kept?.dark ?? darkTheme) && !original ? 'bg-[#121212]' : 'bg-white',
          )}
        />
      )}
    </section>
  )
}
