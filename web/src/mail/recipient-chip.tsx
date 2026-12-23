import { useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Pencil, X } from 'lucide-react'

import type { MailAddress } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuPoint } from '@/components/ui/menu.tsx'
import { cn } from '@/lib/utils.ts'

import { addressFull } from './format.ts'
import { MAIL_NS } from './i18n.ts'

/** What a dragged recipient carries: nothing outside the composer can take it. */
export const RECIPIENT_TYPE = 'application/x-mailroom-recipient'

/** Another field an address can go to. */
export interface RecipientMove {
  label: string
  full: boolean
  onMove: () => void
}

/**
 * A committed address of a recipient field. Pressed, it opens a menu to edit it or move it to
 * another field; it can also be dragged there.
 */
export function RecipientChip({
  address,
  moves,
  disabled,
  onEdit,
  onRemove,
  onDrag,
}: {
  address: MailAddress
  moves: RecipientMove[]
  disabled: boolean
  onEdit: () => void
  onRemove: () => void
  onDrag: (dragging: boolean) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const chip = useRef<HTMLSpanElement>(null)
  const [menu, setMenu] = useState<{ anchor: HTMLElement; point: MenuPoint } | null>(null)

  function openMenu(): void {
    if (!disabled && chip.current !== null) {
      // Under the start of the address: from its end, a short one's menu would reach out of the composer.
      const { left, bottom } = chip.current.getBoundingClientRect()
      setMenu({ anchor: chip.current, point: { x: left, y: bottom + 4 } })
    }
  }

  return (
    <li
      draggable={!disabled}
      onDragStart={(event) => {
        event.dataTransfer.setData(RECIPIENT_TYPE, '')
        event.dataTransfer.effectAllowed = 'move'
        onDrag(true)
      }}
      onDragEnd={() => {
        onDrag(false)
      }}
      className={cn(
        'flex max-w-full items-center gap-1 rounded-md border pr-0.5 text-sm pointer-coarse:select-none',
        !disabled && 'cursor-grab',
      )}
    >
      {/* Not a <button>: Firefox does not start a drag from one. */}
      <span
        ref={chip}
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        data-recipient={address.address.toLowerCase()}
        onClick={openMenu}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openMenu()
          }
        }}
        className={cn(
          'min-w-0 truncate rounded-md py-1 pl-2 outline-none focus-visible:ring-2 focus-visible:ring-ring',
          !disabled && 'hover:text-foreground/80',
        )}
      >
        {addressFull(address)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('compose.removeRecipient', { address: address.address })}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </Button>
      {menu !== null && (
        <Menu
          label={t('compose.recipientActions', { address: address.address })}
          heading={addressFull(address)}
          anchor={menu.anchor}
          point={menu.point}
          items={[
            { label: t('compose.editRecipient'), icon: <Pencil aria-hidden="true" />, onSelect: onEdit },
            ...moves.map(({ label, full, onMove }) => ({
              label: t('compose.moveRecipient', { field: label }),
              icon: <ArrowRight aria-hidden="true" />,
              disabledReason: full ? t('compose.fieldFull') : null,
              onSelect: onMove,
            })),
          ]}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
    </li>
  )
}
