import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, ChevronUp, Clock, MailCheck, Paperclip, Trash2, X } from 'lucide-react'
import { flushSync } from 'react-dom'

import { accountSignatures, type AccountId, type Signature } from '@/api/accounts.ts'
import { ApiRequestError } from '@/api/http.ts'
import { deleteDraft, draftText, scheduleDraft, type MailAddress } from '@/api/mail.ts'
import type { SavedText } from '@/api/saved-texts.ts'
import { useUndoSendSeconds } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Menu } from '@/components/ui/menu.tsx'
import { Textarea } from '@/components/ui/textarea.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { cn } from '@/lib/utils.ts'
import { useLoad } from '@/lib/use-load.ts'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'
import { useConnection } from '@/lib/connection.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { useOfflineConfig } from '@/offline/offline-mail.ts'

import { AttachmentTray } from './attachment-tray.tsx'
import { useCompose } from './compose-context.ts'
import { addressLabel } from './format.ts'
import {
  isBlank,
  MAX_FILES,
  newContentId,
  renamed,
  shownImages,
  uploadProblem,
  type ComposeForm,
  type InlineItem,
  type TrayItem,
} from './compose-form.ts'
import type { ComposeSession, ComposeSource } from './compose-session.ts'
import { DesignedBody } from './designed-body.tsx'
import { DraftModel, loadStart, type ComposeStart, type DraftView, type HeldSchedule } from './draft-model.ts'
import { isBodyEditable } from './editable.ts'
import { MAIL_NS } from './i18n.ts'
import { IdentitySelect } from './identity-select.tsx'
import { forgottenAttachment } from './forgotten-attachment.ts'
import { ImportDialog } from './import-dialog.tsx'
import { newEntry, putOutbox, removeOutbox } from './outbox.ts'
import { composeErrorMessage, mailCodeMessage, mailErrorMessage, scheduleErrorMessage, sentMessage } from './messages.ts'
import { savedTextsQuery } from './queries.ts'
import type { RecipientMove } from './recipient-chip.tsx'
import { RecipientInput, type Typed } from './recipient-input.tsx'
import type { RichEditorHandle } from './rich-editor.tsx'
import { commitTyped, takesRecipient, withRecipients } from './recipients.ts'
import { SavedTextsMenu } from './saved-texts-menu.tsx'
import { followSend, runSend, type SendEnd } from './send-flow.ts'
import { SendLaterDialog } from './send-later-dialog.tsx'
import { SendStatus, type SendState } from './send-status.tsx'
import { SignatureSelect } from './signature-select.tsx'
import {
  defaultSignature,
  fromAddress,
  heldSignature,
  placeTextSignature,
  signaturesOf,
  signedHtml,
} from './signature.ts'
import { useToast } from './toast-context.ts'
import { loadedFolders, roleFolder, useAccountFolders } from './triage-context.ts'

// TipTap is most of the composer's weight: the mail screen loads without it.
const RichEditor = lazy(() => import('./rich-editor.tsx').then((module) => ({ default: module.RichEditor })))

const MAX_SUBJECT = 998
const MAX_TEXT = 100_000
/** The server's default, for an account the API says nothing about. */
const DEFAULT_ATTACHMENT_MB = 10

const RECIPIENT_FIELDS = ['to', 'cc', 'bcc'] as const
type RecipientField = (typeof RECIPIENT_FIELDS)[number]

const NOTHING_TYPED: Record<RecipientField, Typed> = {
  to: { text: '', invalid: false },
  cc: { text: '', invalid: false },
  bcc: { text: '', invalid: false },
}

const TITLES: Record<ComposeSource['kind'], string> = {
  new: 'compose.newMessage',
  mailto: 'compose.newMessage',
  reply: 'compose.reply',
  reply_all: 'compose.replyAll',
  forward: 'compose.forward',
  unsubscribe: 'compose.unsubscribe',
  draft: 'compose.draft',
  recover: 'compose.draft',
  outbox: 'outbox.message',
}

function sendStateOf(send: ComposeStart['send']): SendState {
  switch (send?.state) {
    case 'sending':
      return { kind: 'sending' }
    case 'sent':
      return { kind: 'sent' }
    case 'failed':
      return { kind: 'failed', code: send.code }
    case 'unknown':
      return { kind: 'unknown' }
    case undefined:
      return { kind: 'idle' }
  }
}

/** A send of the draft's key that the server will not let a new version of one written elsewhere leave behind. */
function holdsTheDraft(send: ComposeStart['send']): boolean {
  return send !== null && send.state !== 'failed'
}

/** The editor of the session, in the third pane, once what it starts from is read. */
export function Composer({ session }: { session: ComposeSession }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { account, close } = useCompose()
  // A session starts once: every save replaces the draft it opened, so reading that again could
  // only fail. `account` changes with anything the context holds, and must not start it over.
  const accountOf = useRef(account)
  useEffect(() => {
    accountOf.current = account
  })
  const load = useCallback((signal: AbortSignal) => loadStart(session, accountOf.current, signal), [session])
  const { state, retry } = useLoad(load, (error) => mailErrorMessage(t, error, t('compose.loadFailed')))
  const nothing = state.kind === 'loaded' && state.value === null

  // Reloaded before anything was saved: there is nothing to bring back.
  useEffect(() => {
    if (nothing) {
      close()
    }
  }, [nothing, close])

  if (state.kind === 'loaded' && state.value !== null) {
    return <Editor session={session} start={state.value} />
  }
  return (
    <div className="flex flex-col items-start gap-3">
      {state.kind === 'failed' ? (
        <>
          <p role="alert" className="text-sm">
            {state.message}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={retry}>
              {t('auth.retry')}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              {t('compose.close')}
            </Button>
          </div>
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {t('compose.loading')}
        </p>
      )}
    </div>
  )
}

function SaveStatus({
  view,
  sending,
  limit,
  onSave,
}: {
  view: DraftView
  sending: boolean
  /** The limit the form is over, if any, in words. */
  limit: string | null
  onSave: () => void
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  if (view.state === 'failed') {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-destructive">
          {t('compose.notSaved')} {composeErrorMessage(t, view.error, t('compose.lastGoodKept'), limit)}
        </span>
        <Button type="button" variant="outline" size="xs" onClick={onSave}>
          {t('auth.retry')}
        </Button>
      </div>
    )
  }
  if (sending) {
    return null
  }
  if (view.state === 'saving') {
    return <span className="text-sm text-muted-foreground">{t('compose.saving')}</span>
  }
  if (view.manual) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <span>{t('compose.manualSave')}</span>
        {view.dirty && (
          <Button type="button" variant="outline" size="xs" onClick={onSave}>
            {t('compose.saveDraft')}
          </Button>
        )}
      </div>
    )
  }
  if (view.dirty) {
    return <span className="text-sm text-muted-foreground">{t('compose.saving')}</span>
  }
  return view.ref === null ? null : <span className="text-sm text-muted-foreground">{t('compose.saved')}</span>
}

/** What the composer says of the held send of a draft opened from Drafts. */
function ScheduleBanner({ schedule }: { schedule: HeldSchedule }): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const text = {
    held: () => t('compose.heldScheduled', { when: formatDateTime(i18n.language, schedule.sendAt, timeZone) }),
    cancelling: () => t('compose.heldCancelling'),
    cancelled: () => t('compose.heldCancelled'),
    taken: () => t('compose.heldTaken'),
    cancelFailed: () => t('compose.heldCancelFailed'),
  }[schedule.state]()
  const alert = schedule.state === 'taken' || schedule.state === 'cancelFailed'
  return (
    <p role={alert ? 'alert' : 'status'} className={`rounded-lg border p-2 text-sm ${alert ? 'text-destructive' : ''}`}>
      {text}
    </p>
  )
}

function Editor({ session, start }: { session: ComposeSession; start: ComposeStart }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const compose = useCompose()
  const { attach, announce, close, finishScheduled, finishSent, hide, holdSent, identified, mailChanged } = compose
  const undoSeconds = useUndoSendSeconds()
  const navigate = useNavigate()
  // A version saved on the server is newer than the message in the Outbox, which it replaces.
  const [model] = useState(
    () =>
      new DraftModel(start, () => {
        mailChanged()
        void removeOutbox(start.composeId)
      }),
  )
  const view = useSyncExternalStore(model.subscribe, model.getView)
  const { form } = view
  const [typed, setTyped] = useState(NOTHING_TYPED)
  const [copies, setCopies] = useState(start.form.cc.length + start.form.bcc.length > 0)
  // The address being dragged: Cc and Bcc show meanwhile, to be dropped on.
  const [dragged, setDragged] = useState<{ address: MailAddress; from: RecipientField } | null>(null)
  const dragStarting = useRef<number | undefined>(undefined)
  const fields = useRef<HTMLDivElement>(null)
  // On a phone, From, To and Subject fold into one line once there is someone to write to and a
  // subject, as in a reply: the body takes the room, and the focus.
  const startsFolded = start.form.to.length > 0 && start.form.subject !== ''
  const [fieldsShown, setFieldsShown] = useState(!startsFolded)
  const [send, setSend] = useState<SendState>(() => sendStateOf(start.send))
  const [held, setHeld] = useState(() => holdsTheDraft(start.send))
  const [refusalShown, setRefusalShown] = useState<DraftView['refusedBy']>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'resend' | 'delete' | 'unsaved' | 'plain' | 'later' | 'replace' | null>(null)
  /** Asked before a send whose text says something is attached: the word that does, and what goes on. */
  const [forgotten, setForgotten] = useState<{ word: string; to: 'send' | 'later' } | null>(null)
  // Another client's draft may have what a save, or the editor, would leave out.
  const [loses] = useState(() => start.lossy || (start.elsewhere && start.form.html !== null && !isBodyEditable(start.form.html)))
  const [scheduling, setScheduling] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const unmountSignal = useUnmountSignal()
  const { state: folders } = useAccountFolders(form.account)
  const titleId = useId()
  const subjectId = useId()
  const fieldsId = useId()
  const bodyId = useId()
  const bodyLabelId = useId()
  const problemId = useId()
  /** Switched to rich text here: the editor takes the focus of the button that went. */
  const [richChosen, setRichChosen] = useState(false)
  const toInput = useRef<HTMLInputElement>(null)
  // The fold's two buttons: the one shown takes the focus of the one pressed.
  const foldButton = useRef<HTMLButtonElement>(null)
  const unfoldButton = useRef<HTMLButtonElement>(null)
  // The tray's file input, which Attach in the header opens.
  const filePicker = useRef<HTMLInputElement>(null)
  // The menu of Send's options (Send later, a read receipt), open under its button.
  const [sendMenu, setSendMenu] = useState<HTMLElement | null>(null)
  const sendOptions = useRef<HTMLButtonElement>(null)
  const ccInput = useRef<HTMLInputElement>(null)
  const bodyInput = useRef<HTMLTextAreaElement>(null)
  const richInput = useRef<RichEditorHandle>(null)
  const sending = send.kind === 'sending'
  const spent = send.kind === 'sent'
  const account = compose.account(form.account)
  const { data: savedTexts = [] } = useQuery({ ...savedTextsQuery(), enabled: !start.designed })
  /** Each account's signatures, read once the message goes from it. */
  const [signatures, setSignatures] = useState(() => new Map([[start.account, start.signatures]]))
  const read = signatures.get(form.account)
  const offered = signaturesOf(read ?? [], fromAddress(account, form.from))
  const signed = heldSignature(offered, form)
  // Whose signature the body may hold: what a change of From looks for, to swap it.
  const placedFrom = useRef(offered)
  // None was picked, which a change of From keeps.
  const declined = useRef(false)
  // A change of From still reading its signatures: a send waits for it.
  const changing = useRef(Promise.resolve())
  const replying = start.answers !== null && start.ref === null
  const { attachmentsLost, account: savedIn } = view
  const { refusedBy } = view
  // Keep draft only dismisses the banner: the send still holds the draft.
  // Taken by the worker, the held send goes as scheduled: nothing typed here could follow it.
  const readOnly = (held && view.elsewhere) || refusedBy !== null || view.schedule?.state === 'taken'
  // Read-only, not disabled, so text that exists only here stays selectable while it can't change.
  const locked = readOnly || sending || scheduling || deleting
  // Sent while Mailroom cannot be reached, a message waits in the Outbox, with Offline mail on:
  // not one built elsewhere, nor one a held send still holds.
  const toast = useToast()
  const offlineConfig = useOfflineConfig()
  const offline = useConnection() === 'offline'
  const outboxNow =
    offline &&
    offlineConfig !== null &&
    offlineConfig !== undefined &&
    !start.designed &&
    !view.elsewhere &&
    (view.schedule === null || view.schedule.state === 'cancelled')
  const maxRecipients = account?.max_recipients
  const limitWords = maxRecipients === undefined ? null : t('compose.tooManyRecipients', { count: maxRecipients })

  // What the opening read would have said, had this send been there to read.
  if (refusedBy !== refusalShown) {
    setRefusalShown(refusedBy)
    if (refusedBy !== null) {
      setSend(sendStateOf(refusedBy))
    }
  }

  /** The recipient limit in words, when `current` is over it. */
  function overLimit(current: ComposeForm): string | null {
    const count = current.to.length + current.cc.length + current.bcc.length
    return maxRecipients !== undefined && count > maxRecipients ? limitWords : null
  }
  if (problem !== null && problem === limitWords && overLimit(form) === null) {
    setProblem(null)
  }

  // The rich editor focuses itself once it is loaded.
  const richStart = start.form.html !== null
  useEffect(() => {
    // Folded on a phone, To cannot take the focus: the body does, wherever it is folded.
    if (!replying && !startsFolded) {
      toInput.current?.focus()
    } else if (!richStart) {
      bodyInput.current?.focus()
      bodyInput.current?.setSelectionRange(0, 0)
    }
  }, [replying, startsFolded, richStart])

  useEffect(() => {
    identified(start.composeId, savedIn)
  }, [identified, start.composeId, savedIn])

  useEffect(
    () =>
      attach({
        ref: () => model.queue.ref,
        leave: () => model.leave(),
        focus: () => {
          if (richInput.current === null) {
            bodyInput.current?.focus()
          } else {
            richInput.current.focus()
          }
        },
      }),
    [attach, model],
  )

  // The tab closing takes a request that outlives it. Leaving the mail screen, the page lives on.
  useEffect(() => {
    // Strict Mode unmounts once for show, and leaving may have stopped the queue of an empty form.
    model.queue.resume()
    const flush = (): void => {
      model.queue.flushHidden()
    }
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      void model.leave()
    }
  }, [model])

  const failed = view.state === 'failed'
  useEffect(() => {
    if (!failed) {
      return undefined
    }
    const text = t('compose.notSaved')
    announce({ text, urgent: true })
    // A screen reader only hears a change of text, so the next failure must find it gone.
    return () => {
      announce((said) => (said?.text === text ? null : said))
    }
  }, [failed, announce, t])

  useEffect(() => {
    if (attachmentsLost) {
      announce({ text: t('compose.attachmentsLost'), urgent: true })
    }
  }, [attachmentsLost, announce, t])

  useEffect(() => {
    if (refusedBy !== null) {
      announce({ text: t('compose.heldBySend'), urgent: true })
    }
  }, [refusedBy, announce, t])

  const finish = useCallback(
    (end: SendEnd) => {
      const refused = (error: unknown): void => {
        setSend({ kind: 'refused', error })
        announce({ text: composeErrorMessage(t, error, t('compose.notSent'), t('compose.invalidStored')), urgent: true })
      }
      if (end.kind === 'refused' && end.gone) {
        // Busy until it is found: a Send pressed before that would go from the dead ref.
        void model.queue
          .relocate()
          .catch(() => false)
          .then((found) => {
            model.setBusy(false)
            if (found) {
              setSend({ kind: 'relocated' })
              announce({ text: t('compose.changedElsewhere'), urgent: true })
            } else {
              refused(end.error)
            }
          })
        return
      }
      model.setBusy(false)
      switch (end.kind) {
        case 'sent': {
          // Finishing would close the composer on text that was never saved.
          if (model.getView().refusedBy !== null) {
            setSend({ kind: 'sent' })
            announce({ text: t('compose.alreadySent'), urgent: true })
            return
          }
          const { filed, rejected, note_codes } = end.result
          announce({ text: sentMessage(t, { filed, rejected, note_codes }), urgent: false })
          finishSent({ filed, rejected, note_codes })
          return
        }
        case 'already':
          setHeld(true)
          setSend({ kind: 'sent' })
          announce({ text: t('compose.alreadySent'), urgent: true })
          return
        case 'failed':
          setHeld(false)
          model.queue.release()
          setSend({ kind: 'failed', code: end.code })
          announce({
            text: `${t('compose.notSent')} ${end.code === null ? '' : mailCodeMessage(t, end.code)}`,
            urgent: true,
          })
          return
        case 'unknown':
          setHeld(true)
          setSend({ kind: 'unknown' })
          announce({ text: t('compose.unknown'), urgent: true })
          if (end.gone === true) {
            void model.queue.relocate().catch(() => undefined)
          }
          return
        case 'refused':
          refused(end.error)
          return
        case 'held': {
          const { to, cc, bcc } = model.getView().form
          holdSent(end.held, start.composeId, [...to, ...cc, ...bcc])
        }
      }
    },
    [announce, finishSent, holdSent, model, start.composeId, t],
  )

  // Reopened while its send runs, or found running by a save: it goes on being followed.
  const openedOn = refusedBy ?? start.send
  const running = openedOn?.state === 'sending' ? openedOn.send_id : null
  useEffect(() => {
    if (running === null) {
      return undefined
    }
    model.setBusy(true)
    const controller = new AbortController()
    void followSend(running, controller.signal).then((end) => {
      if (!controller.signal.aborted) {
        finish(end)
      }
    })
    return () => {
      controller.abort()
    }
  }, [running, model, finish])

  /** The text typed in the recipient fields into the draft; false when some of it is no address. */
  function commitRecipients(): boolean {
    const change: Partial<Record<RecipientField, MailAddress[]>> = {}
    const left = { ...typed }
    for (const field of RECIPIENT_FIELDS) {
      const result = commitTyped(form[field], typed[field].text)
      left[field] = { text: result.text, invalid: result.invalid }
      if (result.list.length !== form[field].length) {
        change[field] = result.list
      }
    }
    setTyped(left)
    if (Object.keys(change).length > 0) {
      model.update(change)
    }
    return RECIPIENT_FIELDS.every((field) => !left[field].invalid)
  }

  /** Whether the form can go: its recipients committed and within the limits, else says why. */
  function sendable(): boolean {
    if (model.busy() || deleting || spent || model.getView().refusedBy !== null) {
      return false
    }
    setProblem(null)
    if (!commitRecipients()) {
      setCopies((value) => value || typed.cc.text !== '' || typed.bcc.text !== '')
      setFieldsShown(true)
      return false
    }
    const { form: current } = model.getView()
    if (current.to.length + current.cc.length + current.bcc.length === 0) {
      setProblem(t('compose.noRecipients'))
      setFieldsShown(true)
      return false
    }
    const limit = overLimit(current)
    if (limit !== null) {
      setProblem(limit)
      setFieldsShown(true)
      return false
    }
    return true
  }

  /** The form saved, `model` busy: its ref, or null when it is not saved (said why). */
  async function savedRef(): Promise<string | null> {
    model.setBusy(true)
    await changing.current
    const saved = await model.queue.flush(true)
    const ref = model.queue.ref
    if (!saved || ref === null) {
      const { refusedBy: found } = model.getView()
      // A running send it found has been handed to the effect that follows it, which set this first.
      model.setBusy(found?.state === 'sending')
      setSend(sendStateOf(found))
      // A failed save says so itself. Anything else would otherwise look like a click that did nothing.
      if (model.queue.state !== 'failed') {
        setProblem(t('compose.stillSaving'))
      }
      return null
    }
    return ref
  }

  /** Sends the message, or asks when to, once the user has said so if it mentions an attachment it does not have. */
  function goOn(to: 'send' | 'later'): void {
    // Designed mail is written elsewhere, its files fixed.
    const word = start.designed ? null : forgottenAttachment(model.getView().form, offered)
    if (word === null) {
      proceed(to)
    } else {
      setForgotten({ word, to })
    }
  }

  function proceed(to: 'send' | 'later'): void {
    if (to === 'later') {
      setDialog('later')
    } else {
      void sendDraftNow(false)
    }
  }

  async function sendDraftNow(confirmResend: boolean): Promise<void> {
    if (outboxNow && !confirmResend) {
      await keepInOutbox()
      return
    }
    if (!sendable()) {
      return
    }
    setSend({ kind: 'sending' })
    announce({ text: t('compose.sending'), urgent: false })
    const ref = await savedRef()
    if (ref === null) {
      return
    }
    const signal = unmountSignal()
    // One written elsewhere and sent as it is has no compose id to follow its send by.
    const undoable = undoSeconds > 0 && !confirmResend && !model.getView().elsewhere
    const end = await runSend(ref, confirmResend, signal, undoable)
    if (!signal.aborted) {
      finish(end)
    }
  }

  /** Offline: the form in the Outbox, sent once Mailroom can be reached; the composer closes. */
  async function keepInOutbox(): Promise<void> {
    if (!sendable()) {
      return
    }
    model.setBusy(true)
    await changing.current
    // No save may follow: once Mailroom answers, it would leave a draft beside the message sent.
    const ref = await model.queue.stop()
    const { form: current, account: savedIn } = model.getView()
    let kept = false
    try {
      kept = await putOutbox(
        newEntry({ composeId: start.composeId, account: savedIn, ref, answers: start.answers, forwards: start.forwards, form: current }),
      )
    } catch {
      // Not kept: said below.
    }
    if (!kept) {
      model.queue.resume()
      model.setBusy(false)
      setProblem(t('outbox.keepFailed'))
      return
    }
    model.setBusy(false)
    toast.show({ message: t('outbox.kept') })
    close()
  }

  /** Send later: the draft saved, then held for the worker to send at `at`. */
  async function scheduleAt(at: Date): Promise<void> {
    setDialog(null)
    if (!sendable()) {
      return
    }
    setScheduling(true)
    const ref = await savedRef()
    if (ref === null) {
      setScheduling(false)
      return
    }
    try {
      const held = await scheduleDraft(ref, at)
      finishScheduled(held)
    } catch (error) {
      model.setBusy(false)
      setScheduling(false)
      setProblem(scheduleErrorMessage(t, error))
    }
  }

  async function closeEditor(): Promise<void> {
    if (model.busy() || deleting) {
      return
    }
    commitRecipients()
    if (await model.leave()) {
      close()
    } else if (!model.busy()) {
      setDialog('unsaved')
    }
  }

  async function deleteNow(): Promise<void> {
    setDialog(null)
    setDeleting(true)
    const ref = await model.queue.stop()
    try {
      if (ref !== null) {
        await deleteDraft(ref)
      }
      close()
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'not_found') {
        close()
        return
      }
      model.queue.resume()
      setDeleting(false)
      setProblem(mailErrorMessage(t, error, t('compose.deleteFailed')))
    }
  }

  function openSent(path: string): void {
    hide()
    void navigate({ to: '/mail', search: { account: form.account, folder: path } })
  }

  const sentFolder = roleFolder(loadedFolders(folders), 'sent')
  const title = t(TITLES[session.source.kind])
  const recipientLabels: Record<RecipientField, string> = { to: t('message.to'), cc: t('message.cc'), bcc: t('compose.bcc') }

  function moveRecipient(address: MailAddress, from: RecipientField, to: RecipientField): void {
    const { form: current } = model.getView()
    model.update({
      [from]: current[from].filter((each) => each.address !== address.address),
      [to]: withRecipients(current[to], [address]).list,
    })
    if (to !== 'to') {
      setCopies(true)
    }
  }

  /** The other fields `address` can move to from its menu, which leaves the focus on it there. */
  const movesOf = (address: MailAddress, from: RecipientField): RecipientMove[] =>
    RECIPIENT_FIELDS.filter((field) => field !== from).map((to) => ({
      label: recipientLabels[to],
      full: !takesRecipient(form[to], address),
      onMove: () => {
        flushSync(() => {
          moveRecipient(address, from, to)
        })
        const chips = fields.current?.querySelectorAll<HTMLElement>(`[data-recipients="${to}"] [data-recipient]`) ?? []
        ;[...chips].find((chip) => chip.dataset['recipient'] === address.address.toLowerCase())?.focus()
      },
    }))

  function dragRecipient(address: MailAddress | null, from: RecipientField): void {
    window.clearTimeout(dragStarting.current)
    if (address === null) {
      setDragged(null)
      return
    }
    // A page that changes during dragstart ends the drag in Chrome.
    dragStarting.current = window.setTimeout(() => {
      setDragged({ address, from })
    }, 0)
  }

  const typedRecipient = (field: RecipientField, ref?: typeof toInput): ReactElement => (
    <RecipientInput
      ref={ref}
      field={field}
      label={recipientLabels[field]}
      value={form[field]}
      typed={typed[field]}
      onChange={(value) => {
        model.update({ [field]: value })
      }}
      onTyped={(value) => {
        setTyped((previous) => ({ ...previous, [field]: value }))
      }}
      disabled={locked}
      movesOf={(address) => movesOf(address, field)}
      onDrag={(address) => {
        dragRecipient(address, field)
      }}
      onDropped={
        dragged === null || dragged.from === field || locked || !takesRecipient(form[field], dragged.address)
          ? null
          : () => {
              // Its chip goes with the move, and its dragend with it.
              setDragged(null)
              moveRecipient(dragged.address, dragged.from, field)
            }
      }
    />
  )

  function addFiles(files: File[]): void {
    const added = files.map((file) => ({ kind: 'file' as const, id: crypto.randomUUID(), file }))
    model.update({ tray: [...model.getView().form.tray, ...added] })
  }

  const maxMb = account?.attachment_max_mb ?? DEFAULT_ATTACHMENT_MB
  const shown = shownImages(form.html, form.inline)

  /** Files pasted or dropped into the body, held to the attachments' limits; false when over them. */
  function withinLimits(files: File[]): boolean {
    const current = model.getView().form
    const problem = uploadProblem([...current.tray, ...shownImages(current.html, current.inline)], files, maxMb)
    if (problem === 'count') {
      setProblem(t('compose.tooManyFiles', { count: MAX_FILES }))
    } else if (problem === 'size') {
      setProblem(t('compose.attachmentsTooLarge', { limit: maxMb }))
    }
    return problem === null
  }

  /** Images pasted or dropped into the body, as inline parts under the Content-IDs it shows them by. */
  function addImages(files: File[]): string[] | null {
    if (!withinLimits(files)) {
      return null
    }
    const added: InlineItem[] = files.map((file) => ({ kind: 'file', id: crypto.randomUUID(), file, contentId: newContentId() }))
    model.update({ inline: [...model.getView().form.inline, ...added] })
    return added.map((item) => item.contentId)
  }

  async function toPlainText(): Promise<void> {
    setDialog(null)
    const { html } = model.getView().form
    if (html === null) {
      return
    }
    try {
      const text = await draftText(html)
      model.update({ html: null, text, inline: [] })
    } catch (error) {
      setProblem(mailErrorMessage(t, error, t('compose.plainTextFailed')))
    }
  }

  /** From changes, the draft moving to its account, and the signature where the user left it as it was put there. */
  async function changeFrom(to: AccountId, address: string): Promise<void> {
    const moves = to !== model.getView().form.account
    model.update({ account: to, from: address })
    // At once, not after the pause: a reload looks for the draft in the account the URL names.
    if (moves && model.getView().ref !== null && !model.getView().manual) {
      void model.queue.flush()
    }
    if (start.designed) {
      return
    }
    let known = signatures.get(to)
    if (known === undefined) {
      const signal = unmountSignal()
      try {
        const read = await accountSignatures(to, signal)
        known = read
        setSignatures((all) => new Map(all).set(to, read))
      } catch {
        // Unread, the new address has none: better than leaving the old one's.
        known = []
      }
      if (signal.aborted || model.getView().form.from !== address) {
        return
      }
    }
    swapSignature(signaturesOf(known, address))
  }

  // A new message has no quote to keep the signature above: one can go at its end.
  const signsAtEnd = start.answers === null && start.forwards === null

  /** The plain text becomes `text`, its cursor where it was or at `cursor`: a browser puts it at the end. */
  function setText(text: string, cursor?: number): void {
    const { selectionStart = 0, selectionEnd = 0 } = bodyInput.current ?? {}
    flushSync(() => {
      model.update({ text })
    })
    bodyInput.current?.setSelectionRange(cursor ?? selectionStart, cursor ?? selectionEnd)
  }

  /** The default of `next`, the signatures of the new address, where the body holds one as it was put there. */
  function swapSignature(next: Signature[]): void {
    const { html, text } = model.getView().form
    const before = heldSignature(placedFrom.current, { html, text })
    const after = defaultSignature(next)
    if (before !== 'edited' && !(before === null && declined.current)) {
      if (html !== null) {
        richInput.current?.swapSignature(before?.html ?? null, after?.html ?? null, signsAtEnd)
      } else if (before !== null || signsAtEnd) {
        setText(placeTextSignature(text, placedFrom.current, after, signsAtEnd))
      }
    }
    placedFrom.current = next
  }

  /** The signature the user picked goes in even where they edited the one before. */
  function pickSignature(after: Signature | null): void {
    declined.current = after === null
    const { html, text } = model.getView().form
    if (html === null) {
      setText(placeTextSignature(text, offered, after, signsAtEnd))
    } else {
      richInput.current?.pickSignature(after?.html ?? null, signsAtEnd)
    }
  }

  function insertSavedText({ html, text: added }: SavedText): void {
    const input = bodyInput.current
    if (input === null) {
      richInput.current?.insertSavedText(html)
      return
    }
    const { selectionStart: from, selectionEnd: to } = input
    const { text } = model.getView().form
    if (text.length - (to - from) + added.length > MAX_TEXT) {
      setProblem(t('compose.savedTextTooLong'))
      return
    }
    setText(text.slice(0, from) + added + text.slice(to), from + added.length)
    input.focus()
  }

  function removeItem(item: TrayItem): void {
    model.update({ tray: model.getView().form.tray.filter((each) => each.id !== item.id) })
  }

  function renameItem(item: TrayItem, name: string): void {
    model.update({ tray: model.getView().form.tray.map((each) => (each.id === item.id ? renamed(each, name) : each)) })
  }

  return (
    <form
      aria-labelledby={titleId}
      data-composer
      className="flex flex-1 flex-col gap-3"
      onSubmit={(event) => {
        // Enter in a field never sends: only the Send button does.
        event.preventDefault()
      }}
    >
      {/* Its actions in one row at the top, where they are without scrolling past a long body. */}
      <header className="flex items-center gap-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 id={titleId} className="truncate text-lg font-semibold tracking-tight">
            {title}
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs empty:hidden *:text-xs">
            {refusedBy !== null && <span className="text-destructive">{t('compose.notSaved')}</span>}
            {!readOnly && (
              <SaveStatus view={view} sending={sending} limit={overLimit(form)} onSave={() => void model.queue.flush()} />
            )}
          </div>
        </div>
        {!start.designed && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('compose.attach')}
            title={t('compose.attach')}
            aria-disabled={locked}
            onClick={() => {
              if (!locked) {
                filePicker.current?.click()
              }
            }}
          >
            <Paperclip aria-hidden="true" />
          </Button>
        )}
        {(view.ref !== null || !isBlank(form)) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('compose.deleteDraft')}
            title={t('compose.deleteDraft')}
            aria-disabled={sending || deleting}
            onClick={() => {
              if (!model.busy() && !deleting) {
                setDialog('delete')
              }
            }}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        )}
        <div className="flex">
          <Button
            type="button"
            size="sm"
            className="rounded-r-none"
            aria-disabled={sending || deleting || spent || refusedBy !== null}
            aria-describedby={problem === null ? undefined : problemId}
            onClick={() => {
              // What stops the send is said first.
              if (sendable()) {
                goOn('send')
              }
            }}
          >
            {sending ? t('compose.sending') : scheduling ? t('compose.scheduling') : t('compose.send')}
          </Button>
          <Button
            ref={sendOptions}
            type="button"
            size="icon-sm"
            className="rounded-l-none border-l border-primary-foreground/30"
            aria-label={t('compose.sendOptions')}
            title={t('compose.sendOptions')}
            aria-haspopup="menu"
            aria-expanded={sendMenu !== null}
            // The menu's click-outside does not see this press: a second click closes the menu.
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onClick={(event) => {
              setSendMenu(sendMenu === null ? event.currentTarget : null)
            }}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('compose.close')}
          aria-disabled={sending}
          onClick={() => void closeEditor()}
        >
          <X aria-hidden="true" />
        </Button>
      </header>
      {sendMenu !== null && (
        <Menu
          label={t('compose.sendOptions')}
          anchor={sendMenu}
          items={[
            {
              id: 'later',
              label: t('compose.sendLaterItem'),
              icon: <Clock aria-hidden="true" className="size-4" />,
              disabledReason: sending || scheduling || deleting || spent || refusedBy !== null ? t('compose.sendLaterBusy') : null,
              onSelect: () => {
                if (!model.busy() && !deleting && !spent && refusedBy === null) {
                  goOn('later')
                }
              },
            },
            ...(start.designed
              ? []
              : [
                  {
                    id: 'receipt',
                    label: t('compose.askReceipt'),
                    icon: <MailCheck aria-hidden="true" className="size-4" />,
                    checked: form.asksReceipt === true,
                    disabledReason: locked || spent ? t('compose.sendLaterBusy') : null,
                    onSelect: () => {
                      model.update({ asksReceipt: form.asksReceipt !== true })
                    },
                  },
                ]),
          ]}
          onClose={() => {
            setSendMenu(null)
          }}
        />
      )}
      <SendStatus
        state={send}
        onOpenSent={
          sentFolder === undefined
            ? null
            : () => {
                openSent(sentFolder.path)
              }
        }
        onKeep={() => {
          setSend({ kind: 'idle' })
        }}
        onSendAnyway={
          refusedBy !== null
            ? null
            : () => {
                setDialog('resend')
              }
        }
      />
      {problem !== null && (
        <p id={problemId} role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      {outboxNow && <p className="rounded-lg border p-2 text-sm">{t('outbox.composerHint')}</p>}
      {loses && <p className="rounded-lg border p-2 text-sm">{t(start.form.html === null ? 'compose.lossy' : 'compose.lossyHtml')}</p>}
      {attachmentsLost && <p className="rounded-lg border p-2 text-sm">{t('compose.attachmentsLost')}</p>}
      {view.schedule !== null && <ScheduleBanner schedule={view.schedule} />}
      {readOnly && view.schedule?.state !== 'taken' && <p className="rounded-lg border p-2 text-sm">{t('compose.heldBySend')}</p>}
      {/* Not a fieldset: its content box does not stretch to the height a flex parent gives it, so
          the body could not take the height the fields leave. */}
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {fieldsShown ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            ref={foldButton}
            className="self-start md:hidden"
            aria-expanded
            aria-controls={fieldsId}
            onClick={() => {
              flushSync(() => {
                setFieldsShown(false)
              })
              unfoldButton.current?.focus()
            }}
          >
            {t('compose.foldFields')}
            <ChevronUp aria-hidden="true" />
          </Button>
        ) : (
          <button
            ref={unfoldButton}
            type="button"
            aria-expanded={false}
            aria-controls={fieldsId}
            className="flex min-w-0 items-center gap-2 rounded-md border border-input px-3 py-2 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:hidden"
            onClick={() => {
              flushSync(() => {
                setFieldsShown(true)
              })
              foldButton.current?.focus()
            }}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">
                <span className="text-muted-foreground">{t('message.to')}</span> {form.to.map(addressLabel).join(', ')}
                {form.cc.length + form.bcc.length > 0 && (
                  <span className="text-muted-foreground"> {t('compose.foldCopies', { count: form.cc.length + form.bcc.length })}</span>
                )}
              </span>
              <span className="truncate font-medium">{form.subject === '' ? t('message.noSubject') : form.subject}</span>
            </span>
            <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="sr-only">{t('compose.unfoldFields')}</span>
          </button>
        )}
        <div ref={fields} id={fieldsId} className={cn('flex flex-col gap-3', !fieldsShown && 'max-md:hidden')}>
          <fieldset disabled={locked} className="contents">
            <IdentitySelect
              accounts={compose.accounts}
              account={account}
              value={form.from}
              onChange={(to, address) => {
                changing.current = changeFrom(to, address)
              }}
            />
            {typedRecipient('to', toInput)}
            {copies || dragged !== null ? (
              <>
                {typedRecipient('cc', ccInput)}
                {typedRecipient('bcc')}
              </>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="self-start"
                onClick={() => {
                  flushSync(() => {
                    setCopies(true)
                  })
                  ccInput.current?.focus()
                }}
              >
                {t('compose.showCopies')}
              </Button>
            )}
          </fieldset>
          <div className="flex flex-col gap-1">
            <label htmlFor={subjectId} className="text-sm text-muted-foreground">
              {t('compose.subject')}
            </label>
            <Input
              id={subjectId}
              type="text"
              maxLength={MAX_SUBJECT}
              readOnly={locked}
              value={form.subject}
              onChange={(event) => {
                model.update({ subject: event.target.value })
              }}
            />
          </div>
        </div>
        {form.asksReceipt === true && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <MailCheck aria-hidden="true" className="size-4 shrink-0" />
            <p className="min-w-0 flex-1">{t('compose.asksReceipt')}</p>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={locked}
              aria-label={t('compose.askNoReceipt')}
              onClick={() => {
                model.update({ asksReceipt: false })
                sendOptions.current?.focus()
              }}
            >
              {t('compose.removeReceipt')}
            </Button>
          </div>
        )}
        {start.designed && view.ref !== null ? (
          <DesignedBody
            draftRef={view.ref}
            subject={form.subject}
            locked={locked}
            saved={async () => ((await model.queue.flush(true)) ? model.queue.ref : null)}
            onReplace={() => {
              setDialog('replace')
            }}
          />
        ) : (
          <div className="flex min-h-48 flex-1 flex-col gap-1">
            {form.html === null ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <label id={bodyLabelId} htmlFor={bodyId} className="flex-1 text-sm text-muted-foreground">
                    {t('compose.body')}
                  </label>
                  <SavedTextsMenu savedTexts={savedTexts} disabled={locked} onInsert={insertSavedText} />
                  <fieldset disabled={locked} className="contents">
                    {read !== undefined && <SignatureSelect signatures={offered} held={signed} onChange={pickSignature} />}
                  </fieldset>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={locked}
                    onClick={() => {
                      setRichChosen(true)
                      model.update({ html: signedHtml(model.getView().form.text, offered) })
                    }}
                  >
                    {t('compose.richText')}
                  </Button>
                </div>
                <Textarea
                  ref={bodyInput}
                  id={bodyId}
                  className="flex-1"
                  maxLength={MAX_TEXT}
                  readOnly={locked}
                  value={form.text}
                  onChange={(event) => {
                    model.update({ text: event.target.value })
                  }}
                />
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span id={bodyLabelId} className="flex-1 text-sm text-muted-foreground">
                    {t('compose.body')}
                  </span>
                  <SavedTextsMenu savedTexts={savedTexts} disabled={locked} onInsert={insertSavedText} />
                  <fieldset disabled={locked} className="contents">
                    {read !== undefined && <SignatureSelect signatures={offered} held={signed} onChange={pickSignature} />}
                  </fieldset>
                </div>
                <Suspense fallback={<p className="text-sm text-muted-foreground">{t('compose.loading')}</p>}>
                  <RichEditor
                    ref={richInput}
                    focusStart={replying || startsFolded || richChosen}
                    labelId={bodyLabelId}
                    html={form.html}
                    inline={form.inline}
                    locked={locked}
                    onChange={(html, text) => {
                      model.update({ html, text })
                    }}
                    onImages={addImages}
                    onFiles={(files) => {
                      if (withinLimits(files)) {
                        addFiles(files)
                      }
                    }}
                    onPlainText={() => {
                      setDialog('plain')
                    }}
                  />
                </Suspense>
              </>
            )}
          </div>
        )}
        <fieldset disabled={locked} className="contents">
          <AttachmentTray
            items={form.tray}
            inline={shown}
            maxMb={maxMb}
            fixed={start.designed}
            picker={filePicker}
            onAdd={addFiles}
            onRename={renameItem}
            onRemove={removeItem}
          />
        </fieldset>
      </div>
      {dialog === 'replace' && (
        <ImportDialog
          replacing
          onImport={(source) => model.replace(source)}
          onDone={() => {
            setDialog(null)
            announce({ text: t('designed.replaced'), urgent: false })
          }}
          onCancel={() => {
            setDialog(null)
          }}
        />
      )}
      {dialog === 'later' && (
        <SendLaterDialog
          onPick={(at) => void scheduleAt(at)}
          onCancel={() => {
            setDialog(null)
          }}
        />
      )}
      {forgotten !== null && (
        <Dialog
          label={t('compose.nothingAttached')}
          onCancel={() => {
            setForgotten(null)
          }}
        >
          <p className="text-sm">{t('compose.nothingAttachedQuestion', { word: forgotten.word })}</p>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setForgotten(null)
              }}
            >
              {t('compose.keepEditing')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setForgotten(null)
                proceed(forgotten.to)
              }}
            >
              {t('compose.sendWithout')}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setForgotten(null)
                filePicker.current?.click()
              }}
            >
              {t('compose.attach')}
            </Button>
          </div>
        </Dialog>
      )}
      {dialog === 'resend' && (
        <Dialog
          label={t('compose.sendAnyway')}
          onCancel={() => {
            setDialog(null)
          }}
        >
          <p className="text-sm">{t('compose.sendAnywayQuestion')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDialog(null)
              }}
            >
              {t('compose.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                setDialog(null)
                void sendDraftNow(true)
              }}
            >
              {t('compose.sendAnyway')}
            </Button>
          </div>
        </Dialog>
      )}
      {dialog === 'delete' && (
        <Dialog
          label={t('compose.deleteDraft')}
          onCancel={() => {
            setDialog(null)
          }}
        >
          <p className="text-sm">{t('compose.deleteQuestion')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDialog(null)
              }}
            >
              {t('compose.cancel')}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={() => void deleteNow()}>
              {t('compose.deleteDraft')}
            </Button>
          </div>
        </Dialog>
      )}
      {dialog === 'plain' && (
        <Dialog
          label={t('compose.plainText')}
          onCancel={() => {
            setDialog(null)
          }}
        >
          <p className="text-sm">{t('compose.plainTextQuestion')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDialog(null)
              }}
            >
              {t('compose.cancel')}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={() => void toPlainText()}>
              {t('compose.toPlainText')}
            </Button>
          </div>
        </Dialog>
      )}
      {dialog === 'unsaved' && (
        <Dialog
          label={t('compose.notSaved')}
          onCancel={() => {
            setDialog(null)
          }}
        >
          <p className="text-sm">{t('compose.unsavedQuestion')}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDialog(null)
              }}
            >
              {t('compose.keepEditing')}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={close}>
              {t('compose.closeAnyway')}
            </Button>
          </div>
        </Dialog>
      )}
    </form>
  )
}
