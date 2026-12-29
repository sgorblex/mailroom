import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronDown, ChevronUp, ShieldAlert, ShieldCheck, ShieldQuestionMark, TriangleAlert } from 'lucide-react'

import { AccountName } from '@/accounts/account-name.tsx'
import {
  chooseSenderView,
  readMessage,
  type AnsweringDraft,
  type MailAddress,
  type MessageItem,
  type MessageView as MessageData,
} from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'
import { cn } from '@/lib/utils.ts'

import { useAccountToName } from './account-on-screen.ts'
import { useAnsweringDrafts } from './answering.ts'
import { AnsweringDrafts } from './answering-drafts.tsx'
import { Attachments } from './attachments.tsx'
import { useCompose } from './compose-context.ts'
import { addressFull, addressLabel, formatListDate } from './format.ts'
import { HtmlBody, type RemoteChoice } from './html-body.tsx'
import { MAIL_NS } from './i18n.ts'
import { InviteCard } from './invite-card.tsx'
import { MailingListRow } from './mailing-list.tsx'
import { MessageActions } from './message-actions.tsx'
import { mailErrorMessage } from './messages.ts'
import { fetchPage, messageKey, messageQuery, senderChanged } from './queries.ts'
import { useReadingBack } from './reading-back.ts'
import { ReceiptRequest } from './receipt-request.tsx'
import { ReceiptsBack } from './receipts-back.tsx'
import { authenticationState, recipientSummary, resultText } from './sender-checks.ts'
import { TagChips } from './tag-chips.tsx'
import { tagsNamed } from './tags.ts'
import { useTagging } from './tag-context.ts'
import { senderTime } from './their-time.ts'
import { useToday } from './today.ts'
import { isSameFolder, loadedFolders, roleFolder, useTriage, type Target } from './triage-context.ts'

/**
 * One message, mounted anew (by key) for each: its view choices are never carried over. Read as
 * the latest message of `conversation` (a row of the list), it stands for that row: its action
 * bar acts on the whole conversation, and opening it marks every message of it read. `within`: the
 * conversation it is shown in, whose drafts it shows; alone, it asks for its own. `leaving`:
 * still shown while the next one loads (`ReadingView`), it is no longer the open message.
 */
export function MessageView({
  messageRef,
  conversation,
  within,
  leaving = false,
}: {
  messageRef: string
  conversation?: Target
  within?: Within
  leaving?: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [includeQuoted, setIncludeQuoted] = useState(false)
  // The remote images choice lives as long as this message's view, whatever is shown in it.
  const [remote, setRemote] = useState<RemoteChoice>('blocked')
  // Its images turned out not to be all held by Mailroom, whatever the read says.
  const [notHeld, setNotHeld] = useState(false)
  const onNotHeld = useCallback(() => {
    setNotHeld(true)
  }, [])
  // So does the choice of the HTML's original colours over its dark adaptation.
  const [original, setOriginal] = useState(false)
  // Each view says which choice it was read with: until the new one answers, the old one stays,
  // and nothing may page it with the new choice.
  const query = useQuery({ ...messageQuery(messageRef, includeQuoted), placeholderData: keepPreviousData })
  const state = query.status
  const pending = state === 'pending' || (state === 'success' && query.data.includeQuoted !== includeQuoted)
  const { setOpen, flagsOf, run, folders, loadFolders, visibleRows } = useTriage()
  const { canCompose } = useCompose()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // What opening it marked read: nothing yet, the message alone (`ran`: a request went), or its conversation.
  const marked = useRef<{ whole: boolean; ran: boolean } | null>(null)
  const view = state === 'success' ? query.data.view : null
  const ownDrafts = useAnsweringDrafts(within === undefined ? [view?.message_id] : [])
  const accountFolders = view === null ? undefined : folders[view.account_id]
  // The user's own mail: no server checked who sent it on the way in.
  const inRole = (role: 'sent' | 'drafts' | 'junk'): boolean => {
    const folder = roleFolder(loadedFolders(accountFolders), role)
    return view !== null && folder !== undefined && isSameFolder(folder.path, view.folder)
  }
  const own = inRole('sent') || inRole('drafts')

  // The action bar and the keys act on the open message; opening an unread one marks it read, once, and a
  // failure leaves it unread without a word. A draft stays as it is, and opens in the composer
  // instead, unless its account can't save one (send mode off).
  useEffect(() => {
    if (view === null || leaving) {
      return
    }
    // Acted on as its row in the list, under the folder it was listed under.
    const listedFolder = visibleRows().find((row) => row.ref === view.ref)?.listed_folder
    const single = {
      ref: view.ref,
      account_id: view.account_id,
      folder: view.folder,
      listed_folder: listedFolder,
      flags: view.flags,
      from: view.from,
      tags: view.tags,
    }
    const target = conversation?.ref === view.ref ? conversation : single
    setOpen(target)
    loadFolders(view.account_id, false)
    if (accountFolders === undefined || accountFolders.kind === 'loading' || marked.current?.whole === true) {
      return
    }
    if (marked.current !== null) {
      // The list's row came after the message was read alone (a link followed into the screen):
      // the rest of its conversation is marked read now, unless the message was marked unread since.
      if (target === conversation && (marked.current.ran ? flagsOf(single).seen : !flagsOf(target).seen)) {
        marked.current = { whole: true, ran: true }
        void run({ kind: 'flag', change: { seen: true } }, [target], { silent: true })
      }
      return
    }
    // Decided on the first load only: marked unread while open, it stays so.
    const unread = !view.flags.draft && !flagsOf(target).seen
    marked.current = { whole: target === conversation, ran: unread }
    const folders = loadedFolders(accountFolders)
    const drafts = roleFolder(folders, 'drafts')
    // Gmail lists its drafts by their All Mail copy, which the server finds again in Drafts. That
    // copy does not always carry \Draft (a draft written in Gmail's own web may not), so one listed
    // under Drafts (the folder, or the Drafts of every account) counts as a draft too.
    const allMail = roleFolder(folders, 'all')
    const listedUnder = listedFolder ?? target.listed_folder ?? undefined
    const inDrafts = (path: string | undefined): boolean => drafts !== undefined && path !== undefined && isSameFolder(drafts.path, path)
    const draft =
      inDrafts(view.folder) ||
      (allMail !== undefined && isSameFolder(allMail.path, view.folder) && (view.flags.draft || inDrafts(listedUnder)))
    if (draft && canCompose(view.account_id)) {
      void navigate({
        to: '/mail',
        search: (previous) => ({ ...previous, message: undefined, thread: undefined, compose: view.ref }),
        replace: true,
      })
      return
    }
    if (unread) {
      void run({ kind: 'flag', change: { seen: true } }, [target], { silent: true })
    }
  }, [view, conversation, accountFolders, canCompose, navigate, loadFolders, setOpen, flagsOf, run, visibleRows, leaving])
  useEffect(() => {
    // The keys must not act on the message left while the next one loads.
    if (leaving) {
      setOpen(null)
    }
    return () => {
      setOpen(null)
    }
  }, [setOpen, leaving])

  return (
    <article className="flex flex-1 flex-col gap-4" aria-busy={pending}>
      {state === 'pending' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('message.loading')}
        </p>
      )}
      {state === 'error' && (
        <div className="flex flex-col items-start gap-3">
          <p role="alert" className="text-sm">
            {mailErrorMessage(t, query.error, t('message.loadFailed'))}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void query.refetch()
            }}
          >
            {t('auth.retry')}
          </Button>
        </div>
      )}
      {state === 'success' && (
        <LoadedMessage
          view={query.data.view}
          own={own}
          junk={inRole('junk')}
          within={within ?? { drafts: ownDrafts, messages: [] }}
          includeQuoted={query.data.includeQuoted}
          pending={pending}
          onToggleQuoted={() => {
            setIncludeQuoted(!query.data.includeQuoted)
          }}
          remote={remote === 'blocked' ? unaskedChoice(query.data.view, notHeld) : remote}
          onNotHeld={onNotHeld}
          onChooseRemote={(choice) => {
            setRemote(choice)
            if (choice === 'sender') {
              senderChanged(queryClient, query.data.view.ref, query.data.view.from?.address, { remote_trusted: true })
            }
          }}
          original={original}
          onToggleOriginal={() => {
            setOriginal(!original)
          }}
        />
      )}
    </article>
  )
}

/** A conversation's messages, and the drafts that answer any of them. */
interface Within {
  drafts: readonly AnsweringDraft[]
  messages: readonly MessageItem[]
}

/** What is shown of a message's remote images before the reader chooses. */
function unaskedChoice(view: MessageData, notHeld: boolean): RemoteChoice {
  if (view.remote_trusted) {
    return 'trusted'
  }
  return view.remote_held && !notHeld ? 'held' : 'blocked'
}

function LoadedMessage({
  view,
  own,
  junk,
  within,
  includeQuoted,
  pending,
  onToggleQuoted,
  remote,
  onChooseRemote,
  onNotHeld,
  original,
  onToggleOriginal,
}: {
  view: MessageData
  /** It is in the account's Sent or Drafts folder: it has no authentication to show. */
  own: boolean
  /** It is in Junk, where no receipt is asked about: one would tell a spammer that the address is read. */
  junk: boolean
  /** The drafts to show with it, and the messages they may answer beside it. */
  within: Within
  /** What `view` was read with. */
  includeQuoted: boolean
  /** A reload with the other choice is on its way. */
  pending: boolean
  onToggleQuoted: () => void
  remote: RemoteChoice
  onChooseRemote: (choice: RemoteChoice) => void
  onNotHeld: () => void
  original: boolean
  onToggleOriginal: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  // HTML first, unless the user reads its sender as text; an empty text body opens on the HTML.
  const [html, setHtml] = useState(view.has_html && (view.preferred_view === 'html' || view.text.content === ''))
  const [offer, setOffer] = useState<SenderNotice | null>(null)
  const [answering, setAnswering] = useState(false)
  const [viewFailure, setViewFailure] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const sender = view.from?.address
  const remembered = view.preferred_view === 'text'
  // Each switch or dismissal: an answer landing after one is about an offer no longer shown.
  const shownOffer = useRef(0)

  // A switch is for this message only: it offers to remember Text for the sender, or to forget it
  // when the sender is remembered and HTML is chosen; the offer goes with the next switch.
  function choose(showHtml: boolean): void {
    if (showHtml === html) {
      return
    }
    setHtml(showHtml)
    setViewFailure(null)
    shownOffer.current += 1
    // Not for the user's own messages (Sent, Drafts): their sender is the user.
    setOffer(sender === undefined || own || showHtml !== remembered ? null : showHtml ? 'forget' : 'remember')
  }

  // Accepted, the offer becomes the sender's view (the existing sender views API), and says so.
  function accept(chosen: SenderOffer): void {
    setAnswering(true)
    setViewFailure(null)
    const preferred = chosen === 'remember' ? 'text' : 'html'
    const asked = shownOffer.current
    chooseSenderView(view.ref, preferred)
      .then(() => {
        senderChanged(queryClient, view.ref, sender, { preferred_view: preferred })
        if (asked === shownOffer.current) {
          setOffer(chosen === 'remember' ? 'remembered' : 'forgotten')
        }
      })
      .catch((error: unknown) => {
        if (asked === shownOffer.current) {
          setViewFailure(mailErrorMessage(t, error, t('message.senderViewFailed')))
        }
      })
      .finally(() => {
        setAnswering(false)
      })
  }

  const formatSwitch = view.has_html ? (
    <div role="group" aria-label={t('message.format')} className="flex gap-1 rounded-md border p-0.5">
      <Button
        variant={html ? 'ghost' : 'secondary'}
        size="xs"
        aria-pressed={!html}
        onClick={() => {
          choose(false)
        }}
      >
        {t('message.showText')}
      </Button>
      <Button
        variant={html ? 'secondary' : 'ghost'}
        size="xs"
        aria-pressed={html}
        onClick={() => {
          choose(true)
        }}
      >
        {t('message.showHtml')}
      </Button>
    </div>
  ) : null
  // The switch, then what it offers under it.
  const tools = (
    <div className="flex min-w-0 flex-col items-start gap-2 empty:hidden">
      {formatSwitch}
      {view.has_html && sender !== undefined && (
        // Always there, and in the accessibility tree while empty (not `display: none`), so what comes into it is announced.
        <div role="status" className="empty:sr-only">
          {offer !== null && (
            <SenderViewOffer
              offer={offer}
              sender={sender}
              answering={answering}
              onAccept={accept}
              onDismiss={() => {
                shownOffer.current += 1
                setOffer(null)
                setViewFailure(null)
              }}
            />
          )}
        </div>
      )}
      {viewFailure !== null && (
        <p role="alert" className="text-sm text-destructive">
          {viewFailure}
        </p>
      )}
    </div>
  )

  return (
    <>
      <MessageActions view={view} />
      <MessageHeader view={view} own={own} />
      <AnsweringDrafts drafts={within.drafts} messageId={view.message_id} messages={within.messages} />
      {!own && <ReceiptRequest key={view.ref} view={view} junk={junk} />}
      <ReceiptsBack view={view} />
      <InviteCard view={view} />
      {html ? (
        <HtmlBody
          messageRef={view.ref}
          subject={view.subject}
          remoteImages={view.remote_images}
          loadableRemoteImages={view.loadable_remote_images}
          choice={remote}
          canTrustSender={view.authentication.dmarc_pass}
          onChoose={onChooseRemote}
          onNotHeld={onNotHeld}
          original={original}
          onToggleOriginal={onToggleOriginal}
          tools={tools}
        />
      ) : (
        <TextBody
          key={String(includeQuoted)}
          tools={tools}
          view={view}
          includeQuoted={includeQuoted}
          pending={pending}
          onToggleQuoted={onToggleQuoted}
        />
      )}
      {(view.attachments.length > 0 || view.calendar !== null) && (
        <Attachments messageRef={view.ref} attachments={view.attachments} calendar={view.calendar} />
      )}
    </>
  )
}

/** The tags the message holds, under its subject, each with a × taking it off. */
function MessageTags({ view }: { view: MessageData }): ReactElement | null {
  const tagging = useTagging()
  if (tagging === undefined) {
    return null
  }
  const message = { ref: view.ref, account_id: view.account_id, tags: view.tags }
  return (
    <TagChips
      tags={tagsNamed(tagging.tags, tagging.tagsOf(message))}
      onUntag={(tag) => {
        tagging.untag(message, tag.id)
      }}
    />
  )
}

/**
 * The message's header, short: the subject (beside the way back, where the message takes the
 * list's place), the sender's name and address with a mark of its authentication, the date, to whom,
 * and the account it is in where the screen does not name it (`AccountOnScreen`). Details opens
 * every line in full (From, Authentication, Sent to, To and Cc, Reply to, the full date); the mailing list stays shown. What warns stays shown closed too: a sender's name hiding another address,
 * a sender's domain that looks like another, and a failed authentication.
 */
function MessageHeader({ view, own }: { view: MessageData; own: boolean }): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const today = useToday(timeZone)
  const theirs = own || view.date === null ? null : senderTime(i18n.language, view.date, timeZone)
  const back = useReadingBack()
  const [details, setDetails] = useState(false)
  const state = own ? null : authenticationState(view.authentication)
  const recipients = [...view.to, ...view.cc].map(addressLabel)
  // Many recipients are summed up, as Details does until asked.
  const summary = recipientSummary(view.to, view.cc, view.sent_to)
  const names =
    summary === null
      ? recipients.join(', ')
      : summary.you
        ? t('message.youAndOthers', { count: summary.others })
        : t('message.recipientCount', { count: summary.others })
  const DetailsIcon = details ? ChevronUp : ChevronDown
  const account = useAccountToName(view.account_id)
  return (
    <header className="flex flex-col gap-1.5">
      <div className="flex items-start gap-1">
        {back}
        <h2 className="min-w-0 flex-1 text-lg leading-snug font-semibold tracking-tight break-words">
          {view.subject === '' ? t('message.noSubject') : view.subject}
        </h2>
      </div>
      <MessageTags view={view} />
      <div className="flex flex-col text-sm">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <Sender
              from={view.from}
              // A failure has its own line, closed, and Details's: the mark is for sight only then.
              mark={state !== null && <AuthenticationMark state={state} authentication={view.authentication} worded={state !== 'fail'} />}
            />
          </div>
          {view.date !== null && (
            <time dateTime={view.date} className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {formatListDate(i18n.language, view.date, timeZone, today)}
            </time>
          )}
        </div>
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            aria-expanded={details}
            className="flex min-w-0 items-center gap-0.5 rounded-sm text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-8"
            onClick={() => {
              setDetails(!details)
            }}
          >
            <span className="truncate">
              {recipients.length === 0 ? t('message.details') : t('message.toLine', { names })}
            </span>
            <DetailsIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="sr-only">{details ? t('message.hideDetails') : t('message.details')}</span>
          </button>
          {account !== null && (
            <p className="flex max-w-1/2 shrink-0 text-xs text-muted-foreground">
              <span className="sr-only">{`${t('message.account')}: `}</span>
              <AccountName account={account} />
            </p>
          )}
        </div>
      </div>
      {view.sender_mismatch && view.from !== null && (
        <p className="flex items-start gap-1 text-sm text-destructive">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t('message.senderMismatch', { address: view.from.address })}
        </p>
      )}
      {view.lookalike !== null && (
        <p className="flex items-start gap-1 text-sm text-destructive">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {view.lookalike.imitates === null
              ? t('message.mixedAlphabets', { domain: view.lookalike.domain })
              : t('message.lookalike', { domain: view.lookalike.domain, imitates: view.lookalike.imitates })}
          </span>
        </p>
      )}
      {state === 'fail' && !details && (
        <p className="flex items-start gap-1 text-sm text-destructive">
          <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t('message.authFail')}
        </p>
      )}
      {details && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-md bg-muted/50 p-2 text-sm">
          <AddressRow label={t('message.from')} addresses={view.from === null ? [] : [view.from]} />
          {!own && (
            <>
              <dt className="text-muted-foreground">{t('message.authentication')}</dt>
              <dd>
                <Authentication authentication={view.authentication} />
              </dd>
            </>
          )}
          {view.sent_to !== null && (
            <>
              <dt className="text-muted-foreground">{t('message.sentTo')}</dt>
              <dd className="min-w-0 break-words">{view.sent_to}</dd>
            </>
          )}
          <Recipients view={view} />
          <AddressRow label={t('message.replyTo')} addresses={view.reply_to} />
          {view.date !== null && (
            <>
              <dt className="text-muted-foreground">{t('message.date')}</dt>
              <dd>
                <time dateTime={view.date}>{formatDateTime(i18n.language, view.date, timeZone)}</time>
                {theirs !== null && <span className="text-muted-foreground"> · {t('message.senderTime', { ...theirs })}</span>}
              </dd>
            </>
          )}
        </dl>
      )}
      {/* Out of Details: the list's name says why the action bar offers Unsubscribe. */}
      {view.headers.mailing_list !== null && (
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 text-sm">
          <MailingListRow view={view} />
        </dl>
      )}
    </header>
  )
}

/**
 * A domain in other letters than ASCII as the DNS has it (`xn--…`), `null` for any other: a letter of
 * another alphabet can look just like a known site's.
 */
function asciiDomain(domain: string): string | null {
  // eslint-disable-next-line no-control-regex -- ASCII is what it asks about
  if (/^[\x00-\x7f]*$/.test(domain)) {
    return null
  }
  try {
    return new URL(`http://${domain}`).hostname
  } catch {
    return null
  }
}

/**
 * The sender's name, then their address with the authentication's mark: on one line when both fit,
 * else the address below. The name is the sender's own choice and the checks are for the address's
 * domain, so the address wraps rather than being cut, and the mark stays with it. A domain in another
 * alphabet's letters is given in ASCII too.
 */
function Sender({ from, mark }: { from: MailAddress | null; mark: ReactNode }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const address = from?.address ?? ''
  const at = address.lastIndexOf('@')
  const ascii = asciiDomain(address.slice(at + 1))
  const name = from === null || (from.name === '' && address === '') ? t('message.noSender') : from.name
  const named = name !== '' && name.toLowerCase() !== address.toLowerCase()
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2">
      {named && (
        <span dir="auto" className="max-w-full truncate font-medium">
          {name}
        </span>
      )}
      <span className={cn('flex max-w-full min-w-0 items-start gap-1', named && 'text-xs')}>
        {mark}
        {address !== '' && (
          <span dir="ltr" className="min-w-0 [overflow-wrap:anywhere]">
            {at > 0 && <span className="text-muted-foreground">{address.slice(0, at)}</span>}
            <wbr />
            <span className="font-medium">{address.slice(Math.max(at, 0))}</span>
            {ascii !== null && <span className="text-muted-foreground">{` (${ascii})`}</span>}
          </span>
        )}
      </span>
    </p>
  )
}

/** The authentication's verdict as a mark before the sender's address, worded for a screen reader and on hover. */
function AuthenticationMark({
  state,
  authentication,
  worded,
}: {
  state: ReturnType<typeof authenticationState>
  authentication: MessageData['authentication']
  /** Says the verdict to a screen reader; else for sight only. */
  worded: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [Icon, label, tone] =
    state === 'pass'
      ? [ShieldCheck, t('message.authPass', { domain: authentication.from_domain ?? '' }), 'text-primary']
      : state === 'fail'
        ? [ShieldAlert, t('message.authFail'), 'text-destructive']
        : state === 'unverified'
          ? [ShieldQuestionMark, t('message.authUnverified'), 'text-muted-foreground']
          : [ShieldAlert, t('message.authUnconfirmed'), 'text-muted-foreground']
  return (
    <span title={label} className={`shrink-0 ${tone}`}>
      <Icon aria-hidden="true" className="size-4" />
      {worded && <span className="sr-only">{label}</span>}
    </span>
  )
}

/** What the notice beside the switch says: an offer for the sender, or that it was taken. */
type SenderOffer = 'remember' | 'forget'
type SenderNotice = SenderOffer | 'remembered' | 'forgotten'

/**
 * After a switch, the offer to make it the sender's view (`remember` Text, `forget` it for HTML
 * again), with a dismiss; once accepted, what it did. Laid out as the remote images notice.
 */
function SenderViewOffer({
  offer,
  sender,
  answering,
  onAccept,
  onDismiss,
}: {
  offer: SenderNotice
  sender: string
  answering: boolean
  onAccept: (offer: SenderOffer) => void
  onDismiss: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  if (offer === 'remembered' || offer === 'forgotten') {
    return (
      <p className="text-xs text-muted-foreground">
        {t(offer === 'remembered' ? 'message.senderTextRemembered' : 'message.senderTextForgotten', { sender })}
      </p>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
      <p className="mr-auto text-muted-foreground">
        {t(offer === 'remember' ? 'message.textThisMessage' : 'message.htmlThisMessage')}
      </p>
      <Button
        variant="outline"
        size="sm"
        // A long address wraps inside the card rather than reaching its edge.
        className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal [overflow-wrap:anywhere] aria-disabled:opacity-50"
        aria-disabled={answering}
        onClick={() => {
          if (!answering) {
            onAccept(offer)
          }
        }}
      >
        {t(offer === 'remember' ? 'message.rememberSenderText' : 'message.forgetSenderText', { sender })}
      </Button>
      <Button variant="ghost" size="sm" onClick={onDismiss}>
        {t('message.dismissSenderOffer')}
      </Button>
    </div>
  )
}

function AddressRow({ label, addresses }: { label: string; addresses: MailAddress[] }): ReactElement | null {
  if (addresses.length === 0) {
    return null
  }
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">
        {addresses.map(addressFull).join(', ')}
      </dd>
    </>
  )
}

/** To and Cc in full, or summed up when there are many until the reader asks for them. */
function Recipients({ view }: { view: MessageData }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [expanded, setExpanded] = useState(false)
  const summary = recipientSummary(view.to, view.cc, view.sent_to)
  // One toggle in one place for both states, so the focus stays on it.
  return (
    <>
      {summary === null || expanded ? (
        <>
          <AddressRow label={t('message.to')} addresses={view.to} />
          <AddressRow label={t('message.cc')} addresses={view.cc} />
        </>
      ) : (
        <>
          <dt className="text-muted-foreground">{t('message.recipients')}</dt>
          <dd>
            {summary.you
              ? t('message.youAndOthers', { count: summary.others })
              : t('message.recipientCount', { count: summary.others })}
          </dd>
        </>
      )}
      {summary !== null && (
        <dd className="col-start-2">
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded(!expanded)
            }}
          >
            {expanded ? t('message.hideRecipients') : t('message.showRecipients')}
          </Button>
        </dd>
      )}
    </>
  )
}

/** The account's own authentication server's verdict, with the results it gave when it gave any. */
function Authentication({ authentication }: { authentication: MessageData['authentication'] }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const state = authenticationState(authentication)
  if (state === 'unverified') {
    return (
      <span className="flex flex-col">
        <span className="flex items-start gap-1 text-muted-foreground">
          <ShieldQuestionMark aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t('message.authUnverified')}
        </span>
        <span className="text-xs text-muted-foreground">{t('message.authUnverifiedHint')}</span>
      </span>
    )
  }
  const none = t('message.authNone')
  const results = t('message.authResults', {
    spf: resultText(authentication.spf ?? none, authentication.spf_domain),
    dkim: resultText(authentication.dkim ?? none, authentication.dkim_domain),
    dmarc:
      authentication.dmarc === 'pass' && !authentication.dmarc_pass
        ? t('message.authDmarcNotThisFrom')
        : (authentication.dmarc ?? none),
  })
  const Icon = state === 'pass' ? ShieldCheck : ShieldAlert
  return (
    <span className="flex flex-col">
      <span className={`flex items-start gap-1 ${state === 'fail' ? 'text-destructive' : ''}`}>
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        {state === 'pass'
          ? t('message.authPass', { domain: authentication.from_domain ?? '' })
          : state === 'fail'
            ? t('message.authFail')
            : t('message.authUnconfirmed')}
      </span>
      <span className="text-xs text-muted-foreground">{results}</span>
    </span>
  )
}

type More = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; message: string }

/** The text body, a window at a time ("Show more"), as plain text: never parsed as HTML. */
function TextBody({
  view,
  includeQuoted,
  pending,
  onToggleQuoted,
  tools,
}: {
  view: MessageData
  includeQuoted: boolean
  pending: boolean
  onToggleQuoted: () => void
  /** Shown above the text: the Text and HTML switch. */
  tools?: ReactNode
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [later, setLater] = useState<{ content: string; next: number | null }[]>([])
  const [more, setMore] = useState<More>({ kind: 'idle' })
  const unmountSignal = useUnmountSignal()
  const queryClient = useQueryClient()
  const content = [view.text.content, ...later.map((window) => window.content)].join('')
  const next = later.length === 0 ? view.text.next_offset : (later[later.length - 1]?.next ?? null)

  async function showMore(offset: number): Promise<void> {
    setMore({ kind: 'loading' })
    const signal = unmountSignal()
    try {
      const window = await fetchPage(
        queryClient,
        messageKey(view.ref, offset, includeQuoted),
        (querySignal) => readMessage(view.ref, { offset, includeQuoted }, querySignal),
        signal,
      )
      setLater((value) => [...value, { content: window.text.content, next: window.text.next_offset }])
      setMore({ kind: 'idle' })
    } catch (error) {
      if (!signal.aborted) {
        setMore({ kind: 'failed', message: mailErrorMessage(t, error, t('message.loadFailed')) })
      }
    }
  }

  return (
    <section aria-label={t('message.body')} className="flex flex-col gap-3">
      {tools}
      {view.text.removed_chars > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('message.removedChars', { count: view.text.removed_chars })}
        </p>
      )}
      {view.text.incomplete && <p className="text-xs text-muted-foreground">{t('message.incomplete')}</p>}
      {content === '' ? (
        <p className="text-sm text-muted-foreground">{t('message.noText')}</p>
      ) : (
        <div data-quote-source={view.ref} className="text-sm leading-relaxed break-words whitespace-pre-wrap">
          {content}
        </div>
      )}
      {more.kind === 'failed' && (
        <p role="alert" className="text-sm text-destructive">
          {more.message}
        </p>
      )}
      {view.text.quoted_omitted && <p className="text-xs text-muted-foreground">{t('message.quotedHidden')}</p>}
      <div className="flex flex-wrap gap-2">
        {next !== null && (
          <Button
            variant="outline"
            size="sm"
            aria-disabled={more.kind === 'loading' || pending}
            onClick={() => {
              if (more.kind !== 'loading' && !pending) {
                void showMore(next)
              }
            }}
          >
            {more.kind === 'loading' ? t('message.loadingMore') : t('message.showMore')}
          </Button>
        )}
        {(view.text.quoted_omitted || includeQuoted) && (
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={pending}
            onClick={() => {
              if (!pending) {
                onToggleQuoted()
              }
            }}
          >
            {includeQuoted ? t('message.hideQuoted') : t('message.showQuoted')}
          </Button>
        )}
      </div>
    </section>
  )
}
