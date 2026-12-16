import { createElement, useEffect, useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, Star } from 'lucide-react'

import { useAccountHandled } from '@/accounts/accounts-context.ts'
import type { MessageItem } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

import { unavailableReason, type ActionContext, type MailAction } from './action-registry.ts'
import { MAIL_NS } from './i18n.ts'
import { isHandled, useTriage } from './triage-context.ts'

/**
 * The actions the user chose for message rows, on this message alone, whatever is selected or open.
 * Over the row's end, taking no width, while the row is hovered or has focus. On a touch screen,
 * only once a swipe shows them (`revealed`), until a tap elsewhere, Escape or an action; always
 * there for screen readers. Siblings of the row's link, so a click opens nothing.
 */
export function RowActions({
  message,
  items,
  context,
  compact,
  revealed,
  onClose,
}: {
  message: MessageItem
  items: readonly MailAction[]
  context: ActionContext
  compact: boolean
  revealed: boolean
  onClose: () => void
}): ReactElement | null {
  const bar = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!revealed) {
      return undefined
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || bar.current?.contains(event.target) !== true) {
        onClose()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [revealed, onClose])
  if (items.length === 0) {
    return null
  }
  return (
    <span
      ref={bar}
      data-row-actions
      className={cn(
        'absolute right-2 flex items-center gap-0.5 rounded-md border bg-background shadow-xs',
        compact ? 'top-1' : 'top-2',
        !revealed && [
          // Hidden, it takes no click: a tap on the date opens the message.
          'pointer-events-none opacity-0 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100',
          'group-hover/row:pointer-events-auto group-hover/row:opacity-100',
          // Still there for screen readers.
          'pointer-coarse:sr-only',
        ],
      )}
    >
      {items.map((action) => (
        <RowActionButton
          key={action.id}
          action={action}
          message={message}
          context={context}
          className={cn(revealed && 'pointer-coarse:size-11')}
          onRun={onClose}
        />
      ))}
    </span>
  )
}

/**
 * On a touch screen, the actions the user chose to keep in reach at a message row's end
 * (`appearance.touch_row_actions`), a finger's size each, side by side under the row's date: the
 * row's link leaves them room there (`MessageRow`), so they sit over none of its text. A compact
 * row, of two short lines, keeps them beside its text instead, rather than grow to fit them under
 * the date. A tap acts on this message alone and opens nothing.
 */
export function TouchRowActions({
  message,
  items,
  context,
  compact,
}: {
  message: MessageItem
  items: readonly MailAction[]
  context: ActionContext
  compact: boolean
}): ReactElement | null {
  if (items.length === 0) {
    return null
  }
  return (
    <span
      data-touch-row-actions={items.length === 1 ? 'one' : 'two'}
      className={cn('flex items-center', compact ? 'shrink-0 self-center pr-1' : 'absolute right-0 bottom-1')}
    >
      {items.map((action) => (
        <RowActionButton key={action.id} action={action} message={message} context={context} className="size-11" iconClassName="size-4.5" />
      ))}
    </span>
  )
}

/** One action on a row's message: a toggle keeps one name, its state being `aria-pressed`. */
function RowActionButton({
  action,
  message,
  context,
  className,
  iconClassName = 'size-3.5',
  onRun,
}: {
  action: MailAction
  message: MessageItem
  context: ActionContext
  className?: string
  iconClassName?: string
  /** Called as the action runs. */
  onRun?: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { busy, flagsOf } = useTriage()
  const handledMark = useAccountHandled()(message.account_id)
  const flags = flagsOf(message)
  const label = t(action.label(context))
  const reason = unavailableReason(action, context)
  const disabled = reason !== null || (action.group === 'triage' && busy)
  const toggle =
    action.id === 'star'
      ? { name: t('triage.star'), pressed: flags.flagged, icon: Star, set: 'fill-current text-star' }
      : action.id === 'handled'
        ? { name: t('list.handled'), pressed: isHandled(flags, handledMark), icon: Bookmark, set: 'fill-current text-primary' }
        : null
  // The tooltip says what a click does, the other button's mark too where the two are one.
  const title =
    toggle !== null && handledMark.kind === 'star'
      ? t(action.id === 'star' ? 'triage.starIsHandled' : 'triage.handledIsStar', { action: label })
      : label
  return (
    <Button
      data-row-action={action.id}
      variant="ghost"
      size="icon-xs"
      aria-label={toggle?.name ?? label}
      title={reason === null ? title : `${label}: ${t(reason)}`}
      aria-pressed={toggle?.pressed}
      aria-disabled={disabled}
      className={cn(
        'shrink-0 text-muted-foreground hover:text-foreground',
        'aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground/50 aria-disabled:hover:text-muted-foreground/50',
        className,
      )}
      onClick={() => {
        if (!disabled) {
          onRun?.()
          action.run(context)
        }
      }}
    >
      {createElement(toggle?.icon ?? action.icon(context), {
        'aria-hidden': true,
        className: cn(iconClassName, toggle?.pressed === true && toggle.set),
      })}
    </Button>
  )
}
