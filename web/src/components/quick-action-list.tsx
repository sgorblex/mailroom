import { useRef, useState, type PointerEvent, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'

import type { QuickAction } from '@/api/auth.ts'
import { Button } from '@/components/ui/button.tsx'
import { moved } from '@/lib/moved.ts'
import { cn } from '@/lib/utils.ts'

/**
 * The quick actions in `order`, numbered, each with a button to move it up and one down (for the
 * keyboard and screen readers) and a handle to drag it to its place with a pointer, the list
 * showing where it goes as it moves; `onChange` gets the new order once, where the drag ends. A
 * button that cannot move its action further is greyed out and keeps the focus. Named by
 * `labelledBy`, described by `describedBy`.
 */
export function QuickActionList({
  order,
  onChange,
  labelledBy,
  describedBy,
}: {
  order: readonly QuickAction[]
  onChange: (order: QuickAction[]) => void
  labelledBy: string
  describedBy?: string
}): ReactElement {
  const { t } = useTranslation()
  const list = useRef<HTMLOListElement>(null)
  // The order shown while a drag is on, with the action dragged.
  const [drag, setDrag] = useState<{ action: QuickAction; order: QuickAction[] } | null>(null)
  const shown = drag?.order ?? order

  function move(from: number, to: number): void {
    if (to >= 0 && to < order.length && to !== from) {
      onChange(moved(order, from, to))
    }
  }

  /** Where the pointer at `y` puts the action dragged: past the middle of each item above it. */
  function placeAt(y: number, current: readonly QuickAction[], action: QuickAction): number {
    const items = [...(list.current?.children ?? [])]
    const others = items.filter((item) => item instanceof HTMLElement && item.dataset['action'] !== action)
    const passed = others.filter((item) => {
      const rect = item.getBoundingClientRect()
      return y > rect.top + rect.height / 2
    })
    return Math.min(passed.length, current.length - 1)
  }

  const onPointerDown = (event: PointerEvent<HTMLSpanElement>, action: QuickAction): void => {
    if (event.button !== 0) {
      return
    }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ action, order: [...order] })
  }
  const onPointerMove = (event: PointerEvent<HTMLSpanElement>): void => {
    if (drag === null) {
      return
    }
    const to = placeAt(event.clientY, drag.order, drag.action)
    const from = drag.order.indexOf(drag.action)
    if (to !== from) {
      setDrag({ action: drag.action, order: moved(drag.order, from, to) })
    }
  }
  const onPointerEnd = (): void => {
    if (drag === null) {
      return
    }
    setDrag(null)
    if (drag.order.some((action, at) => action !== order[at])) {
      onChange(drag.order)
    }
  }

  return (
    <ol ref={list} className="flex w-full max-w-sm flex-col text-sm" aria-labelledby={labelledBy} aria-describedby={describedBy}>
      {shown.map((action, at) => {
        const name = t(`appearance.quickActionNames.${action}`)
        return (
          <li
            key={action}
            data-action={action}
            className={cn('flex items-center gap-1 rounded-md', drag?.action === action && 'bg-accent shadow-xs')}
          >
            <span
              aria-hidden="true"
              title={t('appearance.dragToMove')}
              className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing pointer-coarse:size-11"
              onPointerDown={(event) => {
                onPointerDown(event, action)
              }}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
            >
              <GripVertical className="size-4" />
            </span>
            <span className="w-6 shrink-0 text-muted-foreground tabular-nums">{at + 1}.</span>
            <span className="min-w-0 flex-1">{name}</span>
            {(
              [
                ['moveUp', ArrowUp, at - 1, at === 0],
                ['moveDown', ArrowDown, at + 1, at === shown.length - 1],
              ] as const
            ).map(([label, Icon, to, atEnd]) => (
              <Button
                key={label}
                type="button"
                variant="ghost"
                size="icon-sm"
                className="pointer-coarse:size-11 aria-disabled:opacity-50"
                aria-label={t(`appearance.${label}`, { action: name })}
                // Not `disabled`, which would drop the focus of who just moved it to the end.
                aria-disabled={atEnd}
                onClick={() => {
                  move(at, to)
                }}
              >
                <Icon aria-hidden="true" />
              </Button>
            ))}
          </li>
        )
      })}
    </ol>
  )
}
