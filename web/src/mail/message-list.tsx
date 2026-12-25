import { createElement, memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { Bookmark, Check, CircleAlert, Clock, CloudUpload, Forward, ListChecks, Paperclip, Reply, Star } from 'lucide-react'

import { AccountName } from '@/accounts/account-name.tsx'
import { useAccountHandled, useAccountLabel, useAccountName } from '@/accounts/accounts-context.ts'
import type { MatchScope, MessageItem, MessagePage, ScheduledMark, SourceFailure } from '@/api/mail.ts'
import type { RowPart } from '@/api/quick-views.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem, type MenuPoint } from '@/components/ui/menu.tsx'
import { formatDateTime } from '@/lib/format.ts'
import { titleWithKey, useKeyName } from '@/lib/single-keys.ts'
import { useTimeZone } from '@/lib/time-zone.ts'
import { useUnmountSignal } from '@/lib/use-unmount-signal.ts'
import { cn } from '@/lib/utils.ts'
import { useWaitingRefs } from '@/offline/waiting.ts'

import { rowEstimate } from './list-size.ts'
import { measureRow } from './row-measure.ts'
import { listedActions, unavailableReason, type ActionContext } from './action-registry.ts'
import { useCompose } from './compose-context.ts'
import { isConversation, listRow, opened } from './conversations.ts'
import { useDraftFilter } from './filter-draft.ts'
import { useMuting } from './mute-context.ts'
import { useSnoozing } from './snooze-context.ts'
import { addressLabel, formatListDate, formatSendTime } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { noteQuickViewError } from './quick-views.ts'
import { endMessageDrag, startMessageDrag } from './message-drag.ts'
import { ACCOUNT_NOT_FOUND, folderName, mailCodeMessage, mailErrorMessage } from './messages.ts'
import { keptRows, keptTail, withKept, type Kept, type Tail } from './list-tail.ts'
import { useLongPress } from './long-press.ts'
import { fetchPage, firstPageQuery, messagesKey, prefetchMessage } from './queries.ts'
import { useRefresh } from './refresh-context.ts'
import type { MailSearch } from './route-search.ts'
import { SelectMatching } from './select-matching.tsx'
import { SELECT_MODE_KEY } from './shortcuts.ts'
import { SwipeRow } from './swipe-row.tsx'
import { RowTags } from './tag-chips.tsx'
import { tagsNamed } from './tags.ts'
import { useTagging } from './tag-context.ts'
import { TOAST_RETURN_ID } from './toast.tsx'
import { useTriageActions } from './triage-actions.ts'
import { useToday } from './today.ts'
import { isSameFolder, loadedFolders, useTriage, type Flags, type Target } from './triage-context.ts'

type More = { kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; message: string }

/** How many rows short of the last loaded one the view may come before the next page is read. */
const READ_AHEAD = 10

/** How long the mouse rests on a row before its message is read ahead: not every row it crosses. */
const HOVER_PREFETCH_MS = 100

const SHOWS_ALL: readonly RowPart[] = []

/**
 * A folder's messages or a search's, in the order it is read, a page at a time, in a virtualised list (only
 * the rows in view and a few around them are in the page): the next page is read, with the
 * cursor the last page gave, as the view nears the last row loaded. Mounted anew (by key) for each
 * source; its first page is kept a while (`LIST_KEPT`), shown again at once and read again behind
 * it. Each row names where it is: its account and folder in a search, its folder in a folder's
 * subfolders. A page grouped by conversation shows each one as a row (`listRow`), which actions
 * take whole. Invalidating its first page (`messagesKey`) reads the list again, keeping it on show
 * meanwhile: new rows come in at their end, and the rows loaded below it stay, as do the rows in
 * view unless it was at the very top. Under quick filters, a row this screen changed so it no
 * longer matches stays too, until the source changes; under a quick view's filter (`holdRows`), every
 * row gone from the list read again stays, changed here or elsewhere, until the list is left,
 * refreshed (the Refresh button) or a bulk action here ends (`bulkActions`). A row kept is no longer
 * one the list matches: it is not among "all matching", nor selected with them.
 */
export const MessageList = memo(function MessageList({
  source,
  loadPage,
  match,
  searching,
  filtered = false,
  holdRows = false,
  subfolders = false,
  view = false,
  hidden = SHOWS_ALL,
}: {
  /** Names the list, for its pages' query keys. */
  source: string
  loadPage: (cursor: string | null, signal: AbortSignal) => Promise<MessagePage>
  /** What the list shows as a search, for acting on every message it matches; without it, only loaded rows are. */
  match?: MatchScope
  searching: boolean
  /** Narrowed by quick filters: an empty list is no match, not an empty folder. */
  filtered?: boolean
  /** Under a quick view's filter: a row gone from a read of the list again stays until it is left or refreshed. */
  holdRows?: boolean
  /** Read with its subfolders. */
  subfolders?: boolean
  /** A view's list: its rows name their account and folder, and it is no folder. */
  view?: boolean
  /** What its rows leave out, a quick view's choice. */
  hidden?: readonly RowPart[]
}): ReactElement {
  // TanStack Virtual's virtualizer changes in place, which React Compiler's memoised values would not
  // see: this component keeps its own `memo` and callbacks and is left uncompiled. Its rows are not.
  'use no memo'
  const { t } = useTranslation(MAIL_NS)
  const queryClient = useQueryClient()
  const first = useQuery(firstPageQuery(source, loadPage))
  const failure = first.error
  useEffect(() => {
    noteQuickViewError(queryClient, failure)
  }, [queryClient, failure])
  const [tail, setTail] = useState<Tail | null>(null)
  const [more, setMore] = useState<More>({ kind: 'idle' })
  const triage = useTriage()
  const keyName = useKeyName()
  const { removed, setVisible, refreshed, flagsOf } = triage
  const { refreshes } = useRefresh()
  // A refresh, or a bulk action here, since the list was last read: its next read shows the list as it is.
  const generation = refreshes + triage.bulkActions
  const { density } = useAppearance().appearance
  const { selectMode } = triage
  // Under quick filters, a row this screen changed so it no longer matches (read on opening it
  // under Unread) stays on show, read again too, until the source changes.
  const [kept, setKept] = useState<readonly Kept[]>([])
  // The rows read (a page and what was loaded below it), and those shown: with the rows kept.
  const readRows = (page: MessagePage | undefined, rows: Tail | null): MessageItem[] => [...(page?.messages ?? []), ...(rows?.rows ?? [])]
  const shown = (page: MessagePage | undefined, rows: Tail | null): MessageItem[] => withKept(readRows(page, rows), kept)
  // The first page read again: what was loaded after it stays below it.
  const [read, setRead] = useState({ at: first.dataUpdatedAt, page: first.data, generation })
  if (read.at !== first.dataUpdatedAt) {
    const nextTail = keptTail(read.page, tail, first.data)
    setRead({ at: first.dataUpdatedAt, page: first.data, generation })
    setTail(nextTail)
    if (holdRows) {
      // A refresh (the Refresh button) or a bulk action here shows the list as it is now; a read
      // again otherwise (live updates, a change here) takes no row out, but a conversation the
      // list now shows by a newer message. What is read, not what is shown: a row kept is not listed.
      const next = readRows(first.data, nextTail)
      const listed = new Set(next.flatMap((message) => [message.ref, ...(message.conversation?.refs ?? [])]))
      setKept(
        generation !== read.generation
          ? []
          : keptRows(
              shown(read.page, tail).filter((message) => !removed.has(message.ref)),
              next,
              (message) => ![message.ref, ...(message.conversation?.refs ?? [])].some((ref) => listed.has(ref)),
            ),
      )
    } else if (filtered) {
      setKept(
        keptRows(
          shown(read.page, tail).filter((message) => !removed.has(message.ref)),
          readRows(first.data, nextTail),
          (message) => {
            const row = listRow(message)
            return changedHere(row, flagsOf(row))
          },
        ),
      )
    }
  }
  const latestFirst = useRef(first.data)
  useEffect(() => {
    latestFirst.current = first.data
  })
  const [menu, setMenu] = useState<{ row: MessageItem; anchor: HTMLElement; point: MenuPoint } | null>(null)
  const closeMenu = useCallback(() => {
    setMenu(null)
  }, [])
  const unmountSignal = useUnmountSignal()
  const hovered = useRef<number | undefined>(undefined)
  const stopHover = useCallback(() => {
    window.clearTimeout(hovered.current)
  }, [])
  useEffect(() => stopHover, [stopHover])
  const page = first.status === 'success' ? first.data : null
  // Rows moved away since are gone in place.
  const messages = (page === null ? [] : shown(page, tail)).filter((message) => !removed.has(message.ref)).map(listRow)
  const readRefs = new Set(readRows(page ?? undefined, tail).map((message) => message.ref))
  const heldRefs = new Set(kept.flatMap(({ row }) => (readRefs.has(row.ref) ? [] : [row.ref])))
  // A row is selected as its checkbox shows: every one the list matches while all matching are.
  const isSelected = (ref: string): boolean => (triage.matching !== null && !heldRefs.has(ref)) || triage.selection.has(ref)
  useEffect(() => {
    setVisible(messages)
  })
  // Only a page read while the list is shown says the server's flags: the one kept from before may be older than the reads.
  const fetchedHere = first.isFetchedAfterMount
  useEffect(() => {
    if (page !== null && fetchedHere) {
      refreshed(source, page.messages.map(listRow))
    }
  }, [page, fetchedHere, source, refreshed])
  useEffect(
    () => () => {
      setVisible([])
    },
    [setVisible],
  )
  const nextCursor = page === null ? null : tail === null ? page.next_cursor : tail.cursor

  const scroller = useRef<HTMLDivElement>(null)
  // Uncompiled, by the 'use no memo' above.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowEstimate(density, hidden),
    measureElement: measureRow,
    getItemKey: (index) => messages[index]?.ref ?? index,
    overscan: 5,
    // A row whose menu is open stays rendered, scrolled out of view too: the menu gives focus back to it.
    rangeExtractor: (range) => {
      const shown = defaultRangeExtractor(range)
      const held = menu === null ? -1 : messages.findIndex((message) => message.ref === menu.row.ref)
      return held === -1 || shown.includes(held) ? shown : [...shown, held].sort((a, b) => a - b)
    },
  })
  const rows = virtualizer.getVirtualItems()
  // The row at the top of the view stays there as rows come in or go above it.
  const anchor = useRef<{ ref: string; within: number; first: string | undefined; count: number } | null>(null)
  useLayoutEffect(() => {
    const offset = virtualizer.scrollOffset ?? 0
    const held = anchor.current
    if (held !== null && (held.first !== messages[0]?.ref || held.count !== messages.length)) {
      const item = virtualizer.measurementsCache.find((each) => each.key === held.ref)
      if (item !== undefined && item.start + held.within !== offset) {
        virtualizer.scrollToOffset(item.start + held.within)
      }
    }
    // At the very top, new mail shows.
    const top = offset > 0 ? virtualizer.getVirtualItemForOffset(offset) : undefined
    anchor.current =
      top === undefined ? null : { ref: String(top.key), within: offset - top.start, first: messages[0]?.ref, count: messages.length }
  })
  // The view nearing the last row loaded reads the next page; a failed one waits for Try again.
  const lastInView = virtualizer.range?.endIndex ?? -1
  useEffect(() => {
    if (nextCursor !== null && more.kind === 'idle' && lastInView >= messages.length - 1 - READ_AHEAD) {
      void loadMore(nextCursor)
    }
  })
  // The open row comes into view when it changes (j and k), or once the list is read.
  const current = useSearch({ from: '/mail', select: currentRow })
  const latestMessages = useRef(messages)
  useEffect(() => {
    latestMessages.current = messages
  })
  const loaded = page !== null
  useEffect(() => {
    const index = latestMessages.current.findIndex((message) => message.ref === current)
    if (index !== -1) {
      virtualizer.scrollToIndex(index, { align: 'auto' })
    }
  }, [current, loaded, virtualizer])
  // Shift+click sets every row from the one toggled before to this one.
  const lastChecked = useRef<string | null>(null)
  // On a touch screen, a finger held on a row starts select mode with it selected.
  const longPress = useLongPress()
  // Entering or leaving select mode swaps the control that had the focus (Select, the toolbar's
  // way out) for another: the focus, left on nothing, goes to its stand-in.
  const selectButton = useRef<HTMLButtonElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const wasSelecting = useRef(selectMode)
  useEffect(() => {
    if (wasSelecting.current === selectMode) {
      return
    }
    wasSelecting.current = selectMode
    if (!selectMode) {
      lastChecked.current = null
    }
    if (document.activeElement === null || document.activeElement === document.body) {
      const standIn = selectMode ? pane.current?.querySelector<HTMLInputElement>('input[name="all"]') : selectButton.current
      standIn?.focus()
    }
  }, [selectMode])
  // In select mode, a row's link says whether the row is selected (a link takes no checked state).
  const stateId = useId()

  /** Selects or deselects the row at `index`, or with `range` every row from the one toggled before; select mode starts. */
  function toggle(index: number, selected: boolean, range: boolean): void {
    const message = messages[index]
    if (message === undefined) {
      return
    }
    const from = range ? messages.findIndex((each) => each.ref === lastChecked.current) : -1
    lastChecked.current = message.ref
    triage.setSelectMode(true)
    triage.select(from === -1 ? [message] : messages.slice(Math.min(from, index), Math.max(from, index) + 1), selected)
  }

  async function loadMore(cursor: string): Promise<void> {
    setMore({ kind: 'loading' })
    const signal = unmountSignal()
    try {
      const next = await fetchPage(queryClient, messagesKey(source, cursor), (querySignal) => loadPage(cursor, querySignal), signal)
      setTail((value) =>
        // The first page read again meanwhile no longer goes on at `cursor`: the page is stale.
        (value === null ? latestFirst.current?.next_cursor : value.cursor) !== cursor
          ? value
          : {
              rows: [...(value?.rows ?? []), ...next.messages],
              failures: [...(value?.failures ?? []), ...next.failures],
              cursor: next.next_cursor,
            },
      )
      setMore({ kind: 'idle' })
    } catch (error) {
      if (!signal.aborted) {
        noteQuickViewError(queryClient, error)
        setMore({ kind: 'failed', message: mailErrorMessage(t, error, t('list.loadFailed'), ACCOUNT_NOT_FOUND) })
      }
    }
  }

  if (first.status === 'pending') {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t('list.loading')}
      </p>
    )
  }
  if (first.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-3">
        <p role="alert" className="text-sm">
          {mailErrorMessage(t, first.error, t('list.loadFailed'), view ? 'views.notFound' : ACCOUNT_NOT_FOUND)}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            void first.refetch()
          }}
        >
          {t('auth.retry')}
        </Button>
      </div>
    )
  }

  const failures = uniqueFailures([...first.data.failures, ...(tail?.failures ?? [])])
  // Every loaded row the list matches selected, and more to load: the rest of what it matches can
  // be. A row kept on show no longer matches: it is none of them.
  const matchingRows = messages.filter((message) => !heldRefs.has(message.ref))
  const allLoaded = matchingRows.length > 0 && matchingRows.every((message) => triage.selection.has(message.ref))
  const offerMatching = match !== undefined && (triage.matching !== null || (allLoaded && nextCursor !== null))

  return (
    <div ref={pane} className="flex min-h-0 flex-1 flex-col gap-3">
      {failures.length > 0 && <Failures failures={failures} />}
      {/* Every loaded row moved away is not an empty folder while there is more to load. */}
      {messages.length === 0 ? (
        nextCursor === null ? (
          <p className="text-sm text-muted-foreground">
            {searching || filtered ? t('list.noMatches') : view ? t('views.empty') : t('list.empty')}
          </p>
        ) : (
          more.kind === 'loading' && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('list.loadingMore')}
            </p>
          )
        )
      ) : (
        <>
          {selectMode ? (
            <SelectAll messages={messages} />
          ) : (
            <Button
              ref={selectButton}
              variant="ghost"
              size="sm"
              title={titleWithKey(t('triage.selectMode'), keyName(SELECT_MODE_KEY))}
              aria-keyshortcuts={keyName(SELECT_MODE_KEY)}
              // Off the desktop layout the header's menu has it, and a finger held on a row starts it.
              className="self-start not-desktop:hidden pointer-coarse:min-h-11"
              onClick={() => {
                triage.setSelectMode(true)
              }}
            >
              <ListChecks aria-hidden="true" />
              {t('triage.selectMode')}
            </Button>
          )}
          {offerMatching && (
            <SelectMatching loaded={matchingRows.length} held={messages.filter((message) => heldRefs.has(message.ref))} scope={match} />
          )}
          {selectMode && (
            <>
              <span id={`${stateId}-on`} hidden>
                {t('triage.rowSelected')}
              </span>
              <span id={`${stateId}-off`} hidden>
                {t('triage.rowNotSelected')}
              </span>
            </>
          )}
          {/* Its own scroll, taking the height left: the page around it does not scroll. Off the
              desktop layout the rows take the whole width. */}
          <div
            ref={scroller}
            className="@container min-h-0 flex-1 overflow-y-auto rounded-lg border not-desktop:-mx-3 not-desktop:rounded-none not-desktop:border-x-0 not-desktop:border-b-0 not-desktop:pb-[env(safe-area-inset-bottom)]"
          >
            <ul
              id={TOAST_RETURN_ID}
              data-skip-to
              aria-label={searching ? t('list.results') : t('list.messages')}
              data-density={density}
              className="relative divide-y"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {rows.map((row) => {
                const message = messages[row.index]
                if (message === undefined) {
                  return null
                }
                const checked = isSelected(message.ref)
                const press = longPress.bind(() => {
                  toggle(row.index, !checked, false)
                })
                return (
                  // The row's link is what takes focus: its menu key and a right-click reach it from here.
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
                  <li
                    key={row.key}
                    ref={virtualizer.measureElement}
                    data-index={row.index}
                    // Only the rows in view are in the page: each says where it stands in the list.
                    aria-posinset={row.index + 1}
                    aria-setsize={nextCursor === null ? messages.length : -1}
                    className={cn(
                      'group/row absolute top-0 left-0 w-full hover:bg-accent',
                      (message.ref === current || checked) && 'bg-accent',
                      // Selected: a bar along its left edge too, so more than the tint says it.
                      checked && 'before:absolute before:inset-y-0 before:left-0 before:z-10 before:w-1 before:bg-primary',
                      // Its hidden checkbox focused, the row shows it.
                      'has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-ring',
                      // A Shift+click selects rows, not text.
                      selectMode && 'cursor-pointer select-none',
                      // A finger held on it selects it: no text selection or link preview of the browser's.
                      'pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]',
                    )}
                    style={{ transform: `translateY(${String(row.start)}px)` }}
                    // Dragged onto a folder, it moves the selection when it is in it (as every row is while
                    // every matching message is selected), else itself alone.
                    draggable
                    onDragStart={(event) => {
                      const inSelection = isSelected(message.ref)
                      const targets = inSelection ? [...triage.selection.values()] : [message]
                      startMessageDrag(event.dataTransfer, targets, t('list.dragging', { count: targets.length }))
                    }}
                    onDragEnd={endMessageDrag}
                    // Its message is read ahead while the mouse rests on it, or as soon as it is pressed.
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse') {
                        stopHover()
                        hovered.current = window.setTimeout(() => {
                          prefetchMessage(queryClient, message.ref)
                        }, HOVER_PREFETCH_MS)
                      }
                    }}
                    onPointerLeave={stopHover}
                    onPointerDownCapture={() => {
                      prefetchMessage(queryClient, message.ref)
                    }}
                    onPointerDown={press.onPointerDown}
                    onPointerMove={press.onPointerMove}
                    onPointerUp={press.onPointerUp}
                    onPointerCancel={press.onPointerCancel}
                    // In select mode a click anywhere on the row selects or deselects it (Shift: the rows
                    // since the one before), as Ctrl+click or ⌘+click on its link does at any time;
                    // Enter (a click of `detail` 0) still opens it.
                    onClickCapture={(event) => {
                      press.onClickCapture(event)
                      const target = event.target
                      // Not its checkbox, nor its own buttons (the row's actions).
                      if (
                        event.isPropagationStopped() ||
                        event.detail === 0 ||
                        !(target instanceof Element) ||
                        target.closest('input, button') !== null
                      ) {
                        return
                      }
                      const onLink = target.closest('a[data-ref]') !== null
                      if (!(selectMode || ((event.ctrlKey || event.metaKey) && onLink))) {
                        return
                      }
                      event.preventDefault()
                      event.stopPropagation()
                      toggle(row.index, !checked, selectMode && event.shiftKey)
                    }}
                    onContextMenu={(event) => {
                      // A finger held on the row selects it rather than opening its menu.
                      if (longPress.held()) {
                        event.preventDefault()
                        return
                      }
                      const anchor = event.currentTarget.querySelector('a')
                      // Shift+right-click keeps the browser's own menu.
                      if (event.shiftKey || anchor === null) {
                        return
                      }
                      event.preventDefault()
                      // In select mode the menu acts on the selection, which the row joins.
                      if (selectMode && !checked) {
                        toggle(row.index, true, false)
                      }
                      setMenu({ row: message, anchor, point: { x: event.clientX, y: event.clientY } })
                    }}
                    onKeyDown={(event) => {
                      const anchor = event.currentTarget.querySelector('a')
                      if (anchor !== null && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
                        event.preventDefault()
                        if (selectMode && !checked) {
                          toggle(row.index, true, false)
                        }
                        const rect = anchor.getBoundingClientRect()
                        setMenu({ row: message, anchor, point: { x: rect.left, y: rect.bottom } })
                      } else if (selectMode && event.key === ' ' && event.target === anchor) {
                        // Space on the row's link selects it, as on its checkbox; Enter opens it.
                        event.preventDefault()
                        toggle(row.index, !checked, event.shiftKey)
                      }
                    }}
                  >
                    <SwipeRow message={message} compact={density !== 'comfortable'} selecting={selectMode}>
                      {/* Drawn as the row's tint, bar and tick, not as a box: hidden, kept for the keyboard and screen readers. */}
                      <input
                        type="checkbox"
                        name="message"
                        value={message.ref}
                        aria-label={t('triage.select', { subject: message.subject === '' ? t('message.noSubject') : message.subject })}
                        className="sr-only"
                        checked={checked}
                        onChange={(event) => {
                          toggle(row.index, event.target.checked, event.nativeEvent instanceof MouseEvent && event.nativeEvent.shiftKey)
                        }}
                      />
                      <MessageRow
                        message={message}
                        source={searching || view ? 'account' : subfolders ? 'folder' : null}
                        compact={density !== 'comfortable'}
                        oneLine={density === 'one_line'}
                        hidden={hidden}
                        describedBy={selectMode ? `${stateId}-${checked ? 'on' : 'off'}` : undefined}
                      />
                      {/* In select mode, at the row's end: a tick on a selected row, an empty circle on the others. */}
                      {selectMode && (
                        <span
                          aria-hidden="true"
                          data-select-mark
                          className={cn(
                            'mr-3 flex size-5 shrink-0 items-center justify-center self-center rounded-full',
                            checked ? 'bg-primary text-primary-foreground' : 'border-2 border-muted-foreground',
                          )}
                        >
                          {checked && <Check className="size-3.5" strokeWidth={3} />}
                        </span>
                      )}
                    </SwipeRow>
                  </li>
                )
              })}
            </ul>
            {more.kind === 'loading' && (
              <p role="status" className="p-3 text-center text-sm text-muted-foreground">
                {t('list.loadingMore')}
              </p>
            )}
          </div>
        </>
      )}
      {menu !== null && (
        <MessageMenu
          key={`${menu.row.ref} ${String(menu.point.x)} ${String(menu.point.y)}`}
          row={menu.row}
          selected={isSelected(menu.row.ref)}
          anchor={menu.anchor}
          point={menu.point}
          onClose={closeMenu}
        />
      )}
      {more.kind === 'failed' && nextCursor !== null && (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-sm text-destructive">
            {more.message}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadMore(nextCursor)
            }}
          >
            {t('auth.retry')}
          </Button>
        </div>
      )}
    </div>
  )
})

/** The list's current row: the open conversation's, else the open message's. */
function currentRow({ message, thread }: MailSearch): string | undefined {
  return thread ?? message
}

/**
 * The context menu of a row: the registry's actions on the selection when the row is in it, else
 * on the row alone. A picker it opens acts on the selection, so an unselected row becomes it.
 */
function MessageMenu({
  row,
  selected,
  anchor,
  point,
  onClose,
}: {
  row: MessageItem
  /** In the selection, as its checkbox shows. */
  selected: boolean
  anchor: HTMLElement
  point: MenuPoint
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const compose = useCompose()
  const draftFilter = useDraftFilter()
  const muting = useMuting()
  const snoozing = useSnoozing()
  const keyName = useKeyName()
  const targets = selected ? [...triage.selection.values()] : [row]
  // On the selection, the toolbar's actions: on every matching message when they are selected.
  const actions = useTriageActions(selected ? undefined : targets)
  const [only] = targets
  const context: ActionContext = {
    actions,
    message: targets.length === 1 && only !== undefined ? only : null,
    account: null,
    compose,
    openPicker: (picker) => {
      if (!selected) {
        // On this row alone, the selection set aside until the picker closes.
        triage.openPickerFor(row, picker)
      } else if (picker === 'move') {
        triage.setPicker(true)
      } else {
        triage.setAccountPicker(true)
      }
    },
    draftFilter,
    muting,
    snoozing,
  }
  const items: MenuItem[] = [
    ...listedActions('reply', context),
    ...listedActions('message', context),
    ...listedActions('triage', context),
  ].map((action) => {
    const reason = unavailableReason(action, context)
    return {
      label: t(action.label(context)),
      icon: createElement(action.icon(context), { 'aria-hidden': true }),
      shortcut: keyName(action.shortcut),
      disabledReason: reason === null ? null : t(reason),
      destructive: action.destructive,
      onSelect: () => {
        action.run(context)
      },
    }
  })
  return (
    <Menu
      label={t('list.menu', { subject: row.subject === '' ? t('message.noSubject') : row.subject })}
      anchor={anchor}
      point={point}
      items={items}
      onClose={onClose}
    />
  )
}

/** This screen changed a flag of `message` since it was read. */
function changedHere(message: MessageItem, flags: Flags): boolean {
  return flags.seen !== message.flags.seen || flags.flagged !== message.flags.flagged || flags.handled !== message.flags.handled
}

/** Each source once: a later page reports the same failing source again. */
function uniqueFailures(failures: SourceFailure[]): SourceFailure[] {
  const seen = new Set<string>()
  return failures.filter((failure) => {
    const key = JSON.stringify([failure.account_id, failure.folder, failure.code])
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function Failures({ failures }: { failures: SourceFailure[] }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-lg border border-destructive/40 p-3 text-sm">
      <p className="font-medium">{t('list.partial')}</p>
      <ul className="flex flex-col gap-0.5">
        {failures.map((failure) => (
          <li key={JSON.stringify([failure.account_id, failure.folder, failure.code])}>
            {failure.folder === null
              ? t('list.failedAccount', { account: accountName(failure.account_id), reason: mailCodeMessage(t, failure.code, ACCOUNT_NOT_FOUND) })
              : t('list.failedFolder', {
                  account: accountName(failure.account_id),
                  folder: failure.folder,
                  reason: mailCodeMessage(t, failure.code, ACCOUNT_NOT_FOUND),
                })}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Selects every loaded row, or none once all are, select mode staying (unlike a row's last untick). */
function SelectAll({ messages }: { messages: Target[] }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { selection, select, clearSelection, matching } = useTriage()
  const box = useRef<HTMLInputElement>(null)
  const chosen = messages.filter((message) => selection.has(message.ref)).length
  const all = matching !== null || chosen === messages.length
  useEffect(() => {
    if (box.current !== null) {
      box.current.indeterminate = chosen > 0 && !all
    }
  }, [chosen, all])
  return (
    <label className="flex items-center gap-3 px-3 text-sm text-muted-foreground pointer-coarse:min-h-11">
      <input
        ref={box}
        type="checkbox"
        name="all"
        className="size-4 accent-primary pointer-coarse:size-5"
        checked={all}
        onChange={() => {
          if (all) {
            clearSelection()
          } else {
            select(messages, true)
          }
        }}
      />
      {t('triage.selectAll')}
    </label>
  )
}

/** A held send's mark on its row: a clock and when it goes, or that it failed. */
function ScheduledMarkLabel({
  mark,
  timeZone,
  today,
}: {
  mark: ScheduledMark
  timeZone: string | undefined
  today: string
}): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  if (mark.failed) {
    return (
      <span data-scheduled-mark className="flex shrink-0 items-center gap-0.5 self-center text-xs text-destructive">
        <CircleAlert aria-hidden="true" className="size-3.5" />
        {t('list.scheduledFailed')}
      </span>
    )
  }
  const when = t('list.scheduled', { when: formatDateTime(i18n.language, mark.send_at, timeZone) })
  return (
    <span data-scheduled-mark title={when} className="flex shrink-0 items-center gap-0.5 self-center text-xs text-primary tabular-nums">
      <Clock aria-hidden="true" className="size-3.5" />
      <span aria-hidden="true">{formatSendTime(i18n.language, mark.send_at, timeZone, today)}</span>
      <span className="sr-only">{when}</span>
    </span>
  )
}

/**
 * A message's row, or a conversation's: its first writers, how many messages it has, and its
 * latest message's subject, date and opening (not in a compact row). A star and a Handled mark
 * by the date say the row's flags, unless a button under it on a touch screen shows the same. An
 * unread row has a dot before its subject, bold text and the date in the accent; a read row's text
 * is dimmed. What a quick view leaves out (`hidden`) is not there for screen readers either; without
 * the sender, the subject takes its line.
 */
function MessageRow({
  message,
  source,
  compact,
  oneLine = false,
  hidden,
  describedBy,
}: {
  message: MessageItem
  source: 'account' | 'folder' | null
  compact: boolean
  /** Sender, subject (and as much of the opening as fits) and date on one line, where the list is wide enough. */
  oneLine?: boolean
  hidden: readonly RowPart[]
  /** In select mode, the text saying whether the row is selected. */
  describedBy?: string
}): ReactElement {
  const { t, i18n } = useTranslation(MAIL_NS)
  const handledMark = useAccountHandled()(message.account_id)
  const timeZone = useTimeZone()
  const today = useToday(timeZone)
  const accountLabel = useAccountLabel()
  // A conversation stays the current row while another of its messages is read. Only whether it
  // is: opening a message draws its row and the one before again, not every row.
  const current = useSearch({ from: '/mail', select: (search) => message.ref === currentRow(search) })
  const triage = useTriage()
  const flags = triage.flagsOf(message)
  const unread = !flags.seen
  // A Gmail row read from All Mail names the folder it was listed under (its label's), by the
  // sidebar's name for it where the account's folders are listed.
  const shownPath = message.listed_folder ?? message.folder
  const shownFolder = loadedFolders(triage.folders[message.account_id])?.find((each) => isSameFolder(each.path, shownPath))
  const folderLabel = shownFolder === undefined ? shownPath : folderName(t, shownFolder)
  const subject = message.subject === '' ? t('message.noSubject') : message.subject
  const conversation = isConversation(message) ? message.conversation : undefined
  const sender = conversation === undefined ? addressLabel(message.from) : conversation.participants.join(', ')
  const shows = (part: RowPart): boolean => !hidden.includes(part)
  // A held draft's own row, or the conversation a held reply answers.
  const scheduled = conversation?.scheduled ?? message.scheduled ?? null
  // An action done offline waits on it (or on a message of the conversation) to reach the server.
  const waitingRefs = useWaitingRefs()
  const waiting = waitingRefs.has(message.ref) || (conversation?.refs.some((ref) => waitingRefs.has(ref)) ?? false)
  const tagging = useTagging()
  const shownTags = tagging === undefined ? [] : tagsNamed(tagging.tags, tagging.tagsOf(message))
  const subjectText = (
    <>
      {/* Unread: a dot inline at the start of the subject, which a screen reader reads as a word. */}
      {unread && (
        <span data-unread-dot className="mr-1.5 inline-block size-2 rounded-full bg-primary align-middle">
          <span className="sr-only">{`${t('list.unread')}: `}</span>
        </span>
      )}
      {subject}
    </>
  )
  // One line on a wide list: the preview after the subject.
  const oneLinePreview = oneLine && shows('preview') && message.preview !== '' && (
    <span className="hidden font-normal text-muted-foreground @md:inline">{` · ${message.preview}`}</span>
  )
  return (
    <Link
      to="/mail"
      search={(previous) => ({ ...previous, ...opened(message) })}
      aria-current={current ? 'true' : undefined}
      data-ref={message.ref}
      aria-describedby={describedBy}
      aria-haspopup="menu"
      aria-keyshortcuts="Shift+F10"
      // The row drags its messages, not the link's URL.
      draggable={false}
      className={cn(
        // A row of its subject alone is still tall enough for a finger.
        'flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-sm pointer-coarse:min-h-11',
        compact ? 'px-3 py-1.5' : 'p-3',
        // One line, where the list is wide enough (else as compact): the first line's parts join the
        // row (`contents`), ordered sender and count, subject and folder, then the marks and date.
        oneLine && '@md:flex-row @md:items-center @md:justify-start @md:gap-2',
        // The touch screen's buttons under the date (`TouchRowActions`), except in a compact row: the
        // lines after the first stop short of them, and the row is tall enough for them under its
        // first line.
        !compact && [
          'group-has-[[data-touch-row-actions]]/row:min-h-20 group-has-[[data-touch-row-actions]]/row:justify-start',
          'group-has-[[data-touch-row-actions=one]]/row:pr-12 group-has-[[data-touch-row-actions=two]]/row:pr-23',
        ],
      )}
    >
      <span
        className={cn(
          'flex items-baseline gap-2',
          oneLine && '@md:contents',
          // The first line, the date's, goes on over them.
          !compact && 'group-has-[[data-touch-row-actions=one]]/row:-mr-9 group-has-[[data-touch-row-actions=two]]/row:-mr-20',
        )}
      >
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            unread ? 'font-bold' : 'text-muted-foreground',
            oneLine && '@md:-order-2',
            oneLine && shows('sender') && '@md:w-32 @md:flex-none @2xl:w-44',
          )}
        >
          {shows('sender') ? (sender === '' ? t('message.noSender') : sender) : subjectText}
        </span>
        {!shows('sender') && <RowTags tags={shownTags} className={cn(oneLine && '@md:-order-2')} />}
        {conversation !== undefined && (
          <span className={cn('shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums', oneLine && '@md:-order-2')}>
            <span aria-hidden="true">{conversation.count}</span>
            <span className="sr-only">{t('list.conversation', { count: conversation.count })}</span>
          </span>
        )}
        {scheduled !== null && <ScheduledMarkLabel mark={scheduled} timeZone={timeZone} today={today} />}
        {waiting && (
          <span data-waiting-mark title={t('offline.waiting')} className="flex shrink-0 items-center self-center text-muted-foreground">
            <CloudUpload aria-hidden="true" className="size-3.5" />
            <span className="sr-only">{t('offline.waiting')}</span>
          </span>
        )}
        {shows('answered') && message.flags.answered && (
          <Reply role="img" aria-label={t('list.answered')} className="size-3.5 shrink-0 self-center text-muted-foreground" />
        )}
        {shows('answered') && message.flags.forwarded && (
          <Forward role="img" aria-label={t('list.forwarded')} className="size-3.5 shrink-0 self-center text-muted-foreground" />
        )}
        {shows('attachment') && (conversation?.has_attachments ?? message.has_attachments) && (
          <Paperclip role="img" aria-label={t('list.hasAttachments')} className="size-3.5 shrink-0 self-center" />
        )}
        {shows('handled') && flags.handled && handledMark.kind !== 'star' && (
          <Bookmark role="img" aria-label={t('list.handled')} className="size-3 shrink-0 self-center fill-current text-primary group-has-[[data-touch-row-actions]_[data-row-action=handled]]/row:sr-only" />
        )}
        {shows('star') && flags.flagged && (
          <Star
            role="img"
            aria-label={t('list.flagged')}
            className={cn(
              'size-3 shrink-0 self-center fill-current text-star group-has-[[data-touch-row-actions]_[data-row-action=star]]/row:sr-only',
              // Where the star is the Handled mark, the Handled button says it as well.
              handledMark.kind === 'star' && 'group-has-[[data-touch-row-actions]_[data-row-action=handled]]/row:sr-only',
            )}
          />
        )}
        {/* Under the row's actions, if any, while they show: none of it shows past their edge, though
            a screen reader still reads it. */}
        {shows('date') && (
          <span
            className={cn(
              'shrink-0 text-xs tabular-nums',
              unread ? 'font-semibold text-primary' : 'text-muted-foreground',
              'group-has-data-row-actions/row:group-hover/row:text-transparent group-has-data-row-actions/row:group-focus-within/row:text-transparent',
              // No row actions on a touch screen: nothing to hide under.
              unread ? 'pointer-coarse:text-primary!' : 'pointer-coarse:text-muted-foreground!',
            )}
          >
            {formatListDate(i18n.language, message.date, timeZone, today)}
          </span>
        )}
      </span>
      {shows('sender') &&
        (shownTags.length === 0 ? (
          <span className={cn('truncate', unread ? 'font-bold' : 'text-muted-foreground', oneLine && '@md:-order-1 @md:min-w-0 @md:flex-1')}>
            {subjectText}
            {oneLinePreview}
          </span>
        ) : (
          // The tags after the subject, which gives way to them.
          <span className={cn('flex min-w-0 items-center gap-2', oneLine && '@md:-order-1 @md:flex-1')}>
            <span className={cn('min-w-0 truncate', unread ? 'font-bold' : 'text-muted-foreground')}>
              {subjectText}
              {oneLinePreview}
            </span>
            <RowTags tags={shownTags} />
          </span>
        ))}
      {!compact && shows('preview') && message.preview !== '' && (
        <span className="line-clamp-1 text-muted-foreground">{message.preview}</span>
      )}
      {source !== null && shows('folder') && (
        <span className={cn('flex min-w-0 items-center gap-1 text-xs text-muted-foreground', oneLine && '@md:-order-1 @md:max-w-40 @md:shrink-0')}>
          {source === 'account' && (
            <>
              <AccountName account={accountLabel(message.account_id)} className="max-w-1/2" />
              <span aria-hidden="true">·</span>
            </>
          )}
          <span className="truncate">{folderLabel}</span>
        </span>
      )}
    </Link>
  )
}
