import { use, useRef, useState, type PointerEvent, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Ellipsis, type LucideIcon } from 'lucide-react'

import type { Appearance } from '@/api/auth.ts'
import type { MessageItem } from '@/api/mail.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { matchesMedia, REDUCED_MOTION_QUERY, TOUCH_QUERY, useMediaQuery } from '@/lib/media-query.ts'
import { cn } from '@/lib/utils.ts'

import { MAIL_ACTIONS, unavailableReason, type ActionContext } from './action-registry.ts'
import { ComposeContext } from './compose-context.ts'
import { MAIL_NS } from './i18n.ts'
import { useMuting } from './mute-context.ts'
import { rowActions } from './row-action-items.ts'
import { RowActions, TouchRowActions } from './row-actions.tsx'
import { useSnoozing } from './snooze-context.ts'
import { useTriageActions, type TriageActions } from './triage-actions.ts'
import { useTriage, type Action } from './triage-context.ts'

/** How far a finger moves before the swipe is known to go sideways or up and down. */
const SLOP = 10
/** How much of the row's width a swipe must cover to act. */
export const SWIPE_SHARE = 0.35
/** A shorter swipe still acts when the finger leaves this fast (px per ms) and has moved `FLING_MIN`. */
const FLING_SPEED = 0.5
const FLING_MIN = 40
/** A finger held still this long before it lifts flings nothing. */
const STILL_MS = 100
/** A pointer click this soon after a swipe ends is the swipe's own, not a tap. */
const SWIPE_CLICK_MS = 500
/** How long a row that leaves takes to slide off its side, then to close up over its action's colour. */
const SLIDE_MS = 200
const CLOSE_MS = 200
/** Rows sliding away, their action not yet given: no other swipe starts meanwhile. */
let leavingRows = 0

function countLeaving(by: 1 | -1): void {
  leavingRows += by
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

type SwipeKind = Appearance['swipe_left']

/** Unless a row action composes: a stub spares each row the composer's re-renders. */
const NO_COMPOSE: ActionContext['compose'] = { start: () => undefined, canCompose: () => false }

/** What a swipe to one side does to the row: the registry's action, and what it runs. */
interface Swipe {
  label: string
  icon: LucideIcon
  destructive: boolean
  /** The triage action it runs; `menu`: it shows the row's actions; a function opens a picker for the row. */
  action: Action | 'menu' | (() => void)
  /** The row leaves the list (a move): it stays swiped away until the action ends. */
  leaves: boolean
}

interface Gesture {
  pointer: number
  x: number
  y: number
  width: number
  /** Unknown until the finger has moved `SLOP`. */
  sideways: boolean | null
  lastX: number
  lastAt: number
  speed: number
  /** How far the row is moved: towards a side that acts only. */
  dx: number
}

/** The registry's action a swipe of `kind` runs on the row, and the triage action that is; `null` when it cannot be run on it. */
function swipeOf(kind: Exclude<SwipeKind, 'menu' | 'move' | 'snooze'>, actions: TriageActions): { id: string; action: Action } | null {
  switch (kind) {
    case 'none':
      return null
    case 'archive':
      return { id: 'archive', action: { kind: 'archive' } }
    case 'trash':
      return { id: 'trash', action: { kind: 'trash' } }
    case 'star':
      return actions.star === null ? null : { id: 'star', action: { kind: 'flag', change: { flagged: actions.star.flagged } } }
    case 'handled':
      return actions.handled === null ? null : { id: 'handled', action: { kind: 'flag', change: { handled: actions.handled.handled } } }
    case 'read':
      return actions.read === null
        ? null
        : { id: actions.read.seen ? 'markRead' : 'markUnread', action: { kind: 'flag', change: { seen: actions.read.seen } } }
  }
}

/**
 * A message row that a finger swipes left or right to run the action the user chose for that side
 * (`appearance.swipe_left`, `swipe_right`) on this message alone, through the triage path: its
 * outcome and Undo are the toolbar's. Only touch swipes: a mouse drags the row to a folder. The
 * browser keeps vertical scrolling (`touch-action: pan-y`); a swipe is sideways only once the
 * finger has gone further sideways than up or down. While it moves, the action shows behind the
 * row, in its colour once letting go would run it: past `SWIPE_SHARE` of the width, or flung.
 * Short of that the row goes back. A row the action takes away slides off and closes up over that
 * colour before the action runs. A side set to move or snooze opens that picker for the row, as
 * its button does. A side whose action is none, or unavailable here, does not move.
 * Over the row's end come its `RowActions`, on hover or focus, and where a side's action is `menu`,
 * once swiped to it. On a touch screen, at the row's end come its `TouchRowActions`. In select mode,
 * no swipe and no row actions.
 */
export function SwipeRow({
  message,
  compact,
  selecting,
  children,
}: {
  message: MessageItem
  compact: boolean
  /** Select mode: a finger on the row selects it, so it does not swipe. */
  selecting: boolean
  children: ReactNode
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { swipe_left, swipe_right, row_actions, touch_row_actions, quick_actions } = useAppearance().appearance
  const triage = useTriage()
  const actions = useTriageActions([message])
  const touch = useMediaQuery(TOUCH_QUERY, false)
  const composes = [...row_actions, ...(touch ? touch_row_actions : [])].some((kind) => kind === 'reply' || kind === 'forward')
  const compose = composes ? use(ComposeContext) : null
  const muting = useMuting()
  const snoozing = useSnoozing()
  const context: ActionContext = {
    actions,
    message,
    account: null,
    compose: compose ?? NO_COMPOSE,
    // A picker acts on the selection, so the row becomes it.
    // On this row alone, the selection set aside until the picker closes.
    openPicker: (picker) => {
      triage.openPickerFor(message, picker)
    },
    muting,
    snoozing,
  }
  const items = rowActions(row_actions, quick_actions, context)
  // No tooltip on a touch screen to say why one is greyed out: one that cannot run here is left out.
  const inReach = touch
    ? rowActions(touch_row_actions, quick_actions, context).filter((action) => unavailableReason(action, context) === null)
    : []
  const [revealed, setRevealed] = useState(false)
  const closeActions = (): void => {
    setRevealed(false)
  }
  const sideOf = (kind: SwipeKind): Swipe | null => {
    if (kind === 'menu') {
      return items.length === 0
        ? null
        : { label: t('list.rowActions'), icon: Ellipsis, destructive: false, action: 'menu', leaves: false }
    }
    if (kind === 'move' || kind === 'snooze') {
      const entry = MAIL_ACTIONS.find((each) => each.id === kind)
      if (entry === undefined || !entry.available(context) || unavailableReason(entry, context) !== null) {
        return null
      }
      return {
        label: t(entry.label(context)),
        icon: entry.icon(context),
        destructive: false,
        action: () => {
          entry.run(context)
        },
        leaves: false,
      }
    }
    const swipe = swipeOf(kind, actions)
    const entry = swipe === null ? undefined : MAIL_ACTIONS.find((each) => each.id === swipe.id)
    if (swipe === null || entry === undefined || !entry.available(context) || unavailableReason(entry, context) !== null) {
      return null
    }
    return {
      label: t(entry.label(context)),
      icon: entry.icon(context),
      destructive: entry.destructive === true,
      action: swipe.action,
      leaves: swipe.action.kind !== 'flag',
    }
  }
  // A finger moving left uncovers the right edge: the left swipe's action.
  const left = selecting ? null : sideOf(swipe_left)
  const right = selecting ? null : sideOf(swipe_right)
  const [offset, setOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [armed, setArmed] = useState(false)
  // The side the row was last pulled to: its colour stays behind it while it glides back.
  const [side, setSide] = useState(0)
  const gesture = useRef<Gesture | null>(null)
  const outer = useRef<HTMLDivElement>(null)
  // When the last swipe ended: the pointer click right after it is swallowed, so a swipe opens nothing.
  const swipedAt = useRef<number | null>(null)

  const commits = (dx: number, width: number, speed: number): boolean =>
    Math.abs(dx) >= width * SWIPE_SHARE || (Math.abs(dx) >= FLING_MIN && Math.abs(speed) >= FLING_SPEED && Math.sign(speed) === Math.sign(dx))

  function onPointerDown(event: PointerEvent<HTMLDivElement>): void {
    swipedAt.current = null
    if (event.pointerType !== 'touch' || gesture.current !== null || leavingRows > 0 || (left === null && right === null)) {
      return
    }
    gesture.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      width: event.currentTarget.getBoundingClientRect().width,
      sideways: null,
      lastX: event.clientX,
      lastAt: event.timeStamp,
      speed: 0,
      dx: 0,
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>): void {
    const held = gesture.current
    if (held?.pointer !== event.pointerId) {
      return
    }
    const dx = event.clientX - held.x
    const dy = event.clientY - held.y
    if (held.sideways === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP) {
        return
      }
      held.sideways = Math.abs(dx) > Math.abs(dy)
      if (!held.sideways) {
        // Scrolling: the browser has it.
        gesture.current = null
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }
    const elapsed = event.timeStamp - held.lastAt
    if (elapsed > 0) {
      held.speed = (event.clientX - held.lastX) / elapsed
    }
    held.lastX = event.clientX
    held.lastAt = event.timeStamp
    // Only towards a side that acts.
    const shown = dx < 0 ? (left === null ? 0 : dx) : right === null ? 0 : dx
    held.dx = shown
    if (shown !== 0) {
      setSide(Math.sign(shown))
    }
    setOffset(shown)
    setArmed(shown !== 0 && commits(shown, held.width, held.speed))
  }

  function end(event: PointerEvent<HTMLDivElement>, cancelled: boolean): void {
    const held = gesture.current
    if (held?.pointer !== event.pointerId) {
      return
    }
    gesture.current = null
    if (held.sideways !== true) {
      return
    }
    swipedAt.current = event.timeStamp
    setDragging(false)
    const speed = event.timeStamp - held.lastAt > STILL_MS ? 0 : held.speed
    const { dx } = held
    const swipe = dx < 0 ? left : dx > 0 ? right : null
    if (cancelled || swipe === null || !commits(dx, held.width, speed)) {
      goBack()
      return
    }
    if (swipe.action === 'menu') {
      goBack()
      setRevealed(true)
      return
    }
    if (typeof swipe.action === 'function') {
      goBack()
      swipe.action()
      return
    }
    if (!swipe.leaves) {
      goBack()
      void triage.run(swipe.action, [message])
      return
    }
    // Away off the row's side, then its height closes up over the action's colour, which stays
    // until the row is gone: only then does the action run, so a quick answer cannot cut the
    // colour short. Where the move fails, the row comes back.
    // Armed whatever the last move read: a fling commits on its speed at letting go.
    setArmed(true)
    setOffset(Math.sign(dx) * held.width)
    void leave(swipe.action)
  }

  /** The row back in place, its colour behind it until it gets there. */
  function goBack(): void {
    setArmed(false)
    setOffset(0)
    const moving = !matchesMedia(REDUCED_MOTION_QUERY, false)
    window.setTimeout(
      () => {
        // Unless pulled again meanwhile.
        if (gesture.current?.sideways !== true) {
          setSide(0)
        }
      },
      moving ? SLIDE_MS : 0,
    )
  }

  async function leave(action: Action): Promise<void> {
    const box = outer.current
    const moving = !matchesMedia(REDUCED_MOTION_QUERY, false)
    let ran: Promise<void>
    countLeaving(1)
    try {
      if (moving && box !== null) {
        await wait(SLIDE_MS)
        box.style.height = `${String(box.offsetHeight)}px`
        // Laid out at its height first, so that the change to 0 is a transition.
        box.getBoundingClientRect()
        box.style.transition = `height ${String(CLOSE_MS)}ms ease-out`
        box.style.height = '0px'
        await wait(CLOSE_MS)
      }
      // Given, the action takes the row off the list at once: the next swipe need not wait for the server.
      ran = triage.run(action, [message])
    } finally {
      countLeaving(-1)
    }
    try {
      await ran
    } finally {
      if (box !== null) {
        box.style.height = ''
        box.style.transition = ''
      }
      setArmed(false)
      setOffset(0)
      setSide(0)
    }
  }

  const shown = side < 0 ? left : side > 0 ? right : null
  const Icon = shown?.icon
  return (
    <div ref={outer} className={cn('relative w-full', offset !== 0 && 'overflow-hidden')}>
      {shown !== null && Icon !== undefined && (
        <div
          aria-hidden="true"
          className={cn(
            'absolute inset-0 flex items-center gap-2 px-5 text-sm font-medium',
            side < 0 ? 'justify-end' : 'justify-start',
            // One colour, the action's, from the first move: only its icon says when letting go would act.
            shown.destructive ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground',
          )}
        >
          <Icon className={cn('size-4 shrink-0 transition-transform motion-reduce:transition-none', armed && 'scale-125')} />
          {shown.label}
        </div>
      )}
      {/* The row's own controls (link, checkbox, toggles) stay the way to act without a swipe. */}
      <div
        className={cn(
          'relative flex w-full items-start',
          (left !== null || right !== null) && 'touch-pan-y touch-pinch-zoom',
          side !== 0 && 'bg-background',
          !dragging && 'transition-transform duration-200 motion-reduce:transition-none',
        )}
        style={offset === 0 ? undefined : { transform: `translateX(${String(offset)}px)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => {
          end(event, false)
        }}
        onPointerCancel={(event) => {
          end(event, true)
        }}
        onClickCapture={(event) => {
          // A keyboard or assistive technology click (`detail` 0) is never a swipe's.
          const at = swipedAt.current
          if (at !== null && event.detail !== 0 && event.timeStamp - at < SWIPE_CLICK_MS) {
            swipedAt.current = null
            event.preventDefault()
            event.stopPropagation()
          }
        }}
      >
        {children}
        {/* Not in select mode: they would cover the row's tick, and act on this row alone. */}
        {!selecting && (
          <>
            <TouchRowActions message={message} items={inReach} context={context} compact={compact} />
            <RowActions
              message={message}
              // Until a swipe shows them, they are there for screen readers: not twice.
              items={revealed ? items : items.filter((action) => !inReach.includes(action))}
              context={context}
              compact={compact}
              revealed={revealed}
              onClose={closeActions}
            />
          </>
        )}
      </div>
    </div>
  )
}
