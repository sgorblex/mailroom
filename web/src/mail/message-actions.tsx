import { createElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal } from 'lucide-react'

import { useAccountName } from '@/accounts/accounts-context.ts'
import type { MessageView } from '@/api/mail.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { titleWithKey, useKeyName, useSingleKeys } from '@/lib/single-keys.ts'
import { cn } from '@/lib/utils.ts'

import { messageOverflowOrder, useOverflow } from './action-overflow.ts'
import { listedActions, triageMenuItem, unavailableReason, type ActionContext, type MailAction } from './action-registry.ts'
import { useCompose } from './compose-context.ts'
import { EditActions } from './edit-actions.tsx'
import { editActionsItem } from './edit-actions-item.ts'
import { useDraftFilter } from './filter-draft.ts'
import { MAIL_NS } from './i18n.ts'
import { useMailLayout } from './mail-layout.ts'
import { useMuting } from './mute-context.ts'
import { unsubscribeWay } from './list-unsubscribe.ts'
import { UnsubscribeDialog } from './mailing-list.tsx'
import { inOrder, isQuickAction, quickActionIds } from './quick-action-order.ts'
import { useUGoesBack } from './reading-pane.ts'
import { overlayOpen } from './shortcuts.ts'
import { useSnoozing } from './snooze-context.ts'
import { TriageButtons, TriagePickers } from './toolbar.tsx'
import { useTriageActions } from './triage-actions.ts'
import { useOpenMessage, useTriage } from './triage-context.ts'

type Picker = 'move' | 'account'

/**
 * The open message's action bar, all from the action registry: Reply, Reply all and Forward, which
 * open the composer; its quick actions as icon buttons, in the user's order (`appearance.quick_actions`,
 * which the selection's bar follows too; on the message, or the conversation it stands for, whatever
 * is selected in the list; Unsubscribe on a message from a mailing list that names a way to); the
 * rest (print, download, a filter drafted from it) in a More menu, which ends with Edit actions…
 * (`EditActions`). All on one row: the buttons that do not fit go to the top of the More menu, in
 * the order `messageOverflowOrder` gives them up. Once muted, says so, and when the account's Run filters is off, that muting has no effect until it is on.
 *
 * With nothing selected the screen's keys act on the open message too, so its pickers are the
 * screen's (`v` opens the move picker here); with a selection those are the list toolbar's, and
 * this bar keeps its own.
 *
 * But on the desktop layout the bar is fixed at the foot of the screen, or of its pane in the split
 * view, above the phone's tab bar and the home indicator, Reply, Reply all and Forward as icons. Its height is then
 * `--action-bar`, which the toasts and the reading pane leave free.
 */
export function MessageActions({ view }: { view: MessageView }): ReactElement {
  const { account_id: account, ref: messageRef } = view
  const { t, i18n } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const uGoesBack = useUGoesBack()
  const compose = useCompose()
  const draftFilter = useDraftFilter()
  const muting = useMuting()
  const snoozing = useSnoozing()
  const accountName = useAccountName()
  const hintId = useId()
  const docked = useMailLayout() !== 'desktop'
  const bar = useRef<HTMLDivElement>(null)
  useDockedHeight(bar, docked)
  // The triage actions wait for the view to have set the open message (its flags, its row).
  const opened = useOpenMessage()
  const open = opened?.ref === messageRef ? opened : null
  const actions = useTriageActions(open === null ? [] : [open])
  const shared = triage.selection.size === 0
  const [own, setOwn] = useState<Picker | null>(null)
  const picker = shared ? triage.picker : own === 'move'
  const accountPicker = shared ? triage.accountPicker : own === 'account'
  const trigger = useRef<HTMLButtonElement>(null)
  const accountTrigger = useRef<HTMLButtonElement>(null)
  const row = useRef<HTMLDivElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  // The More button the menu is open under.
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [editing, setEditing] = useState(false)
  const [unsubscribing, setUnsubscribing] = useState(false)
  const way = unsubscribeWay(view, compose.canCompose(account))
  if (shared && own !== null) {
    setOwn(null)
  }
  // Escape closes this bar's own picker, before the screen's keys see it (they would clear the
  // selection); a dialog or a menu open over it takes Escape first.
  useEffect(() => {
    if (own === null) {
      return
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented && !overlayOpen()) {
        event.preventDefault()
        setOwn(null)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [own])

  const closePicker = (kind: Picker): void => {
    if (!shared) {
      setOwn(null)
    } else if (kind === 'move') {
      triage.setPicker(false)
    } else {
      triage.setAccountPicker(false)
    }
  }
  const context: ActionContext = {
    actions,
    message: { ref: messageRef, account_id: account },
    account,
    compose,
    openPicker: (kind) => {
      if (!shared) {
        setOwn((current) => (current === kind ? null : kind))
      } else if (kind === 'move') {
        triage.setPicker(!picker)
      } else {
        triage.setAccountPicker(!accountPicker)
      }
    },
    draftFilter,
    muting,
    snoozing,
    unsubscribing:
      way === null
        ? undefined
        : () => {
            setUnsubscribing(true)
          },
  }
  const muted = muting?.mutedAs(messageRef)
  const singleKeys = useSingleKeys()
  const keyName = useKeyName()
  const { quick_actions } = useAppearance().appearance
  const answers = listedActions('reply', context)
  const allowed = answers.every((action) => unavailableReason(action, context) === null)
  const messageForms = listedActions('message', context)
  const forms = messageForms.filter((action) => !isQuickAction(action))
  const quick = inOrder([...listedActions('triage', context), ...messageForms.filter(isQuickAction)], quickActionIds(quick_actions))
  const quickIds = quick.map((action) => action.id).join(' ')
  // The compiler keeps it the same array while `quickIds` is the same, as `useOverflow` needs.
  const overflowOrder = messageOverflowOrder(quickIds.split(' '))
  // Labels in another language take another width.
  const overflow = useOverflow(row, `${answers.map((action) => action.id).join(' ')} ${quickIds} ${i18n.language}`, docked, overflowOrder)
  const overflowed = [...answers, ...quick].filter((action) => overflow.has(action.id))
  const answerItem = (action: MailAction): MenuItem => ({
    id: action.id,
    label: t(action.label(context)),
    icon: createElement(action.icon(context), { 'aria-hidden': true, className: 'size-4' }),
    shortcut: keyName(action.shortcut),
    disabledReason: allowed ? null : t('compose.offHint'),
    onSelect: () => {
      action.run(context)
    },
  })
  const triageItem = (action: MailAction): MenuItem =>
    triageMenuItem(t, action, context, { shortcuts: shared && singleKeys, uGoesBack })
  const formItem = (action: MailAction): MenuItem => {
    const reason = unavailableReason(action, context)
    return {
      id: action.id,
      label: t(action.label(context)),
      icon: createElement(action.icon(context), { 'aria-hidden': true, className: 'size-4' }),
      disabledReason: reason === null ? null : t(reason),
      onSelect: () => {
        action.run(context)
      },
    }
  }

  return (
    <div
      ref={bar}
      className={cn(
        'flex flex-col gap-2',
        docked &&
          'fixed inset-x-0 bottom-(--tab-bar) z-30 max-h-[60dvh] overflow-y-auto border-t bg-background px-3 pt-2 pb-2 md:pb-[calc(0.5rem+env(safe-area-inset-bottom))]',
      )}
    >
      <div
        ref={row}
        role="group"
        aria-label={t('triage.label')}
        className="flex items-center gap-1"
      >
        {answers.map((action) => (
          <Button
            key={action.id}
            data-action={action.id}
            hidden={overflow.has(action.id)}
            type="button"
            variant="outline"
            size="sm"
            title={titleWithKey(t(action.label(context)), keyName(action.shortcut))}
            aria-keyshortcuts={keyName(action.shortcut)}
            aria-disabled={!allowed}
            aria-describedby={allowed ? undefined : hintId}
            // Keeps the text selected in the message, which a reply quotes.
            onMouseDown={(event) => {
              event.preventDefault()
            }}
            onClick={() => {
              if (allowed) {
                action.run(context)
              }
            }}
          >
            {createElement(action.icon(context), { 'aria-hidden': true })}
            <span className={cn(docked && 'sr-only sm:not-sr-only')}>{t(action.label(context))}</span>
          </Button>
        ))}
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
        <TriageButtons
          listed={quick}
          context={context}
          // With a selection the keys act on it, not on the open message these buttons act on.
          shortcuts={shared && singleKeys}
          picker={picker}
          accountPicker={accountPicker}
          trigger={trigger}
          accountTrigger={accountTrigger}
          overflow={overflow}
        />
        <Button
          ref={moreButton}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('message.more')}
          title={t('message.more')}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          // The menu's click-outside does not see this press: a second click closes the menu.
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            setMenu(menu === null ? event.currentTarget : null)
          }}
        >
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </div>
      {menu !== null && (
        <Menu
          label={t('message.more')}
          anchor={menu}
          items={[
            ...overflowed.map((action) => (action.group === 'reply' ? answerItem(action) : triageItem(action))),
            ...forms.map(formItem),
            editActionsItem(t, () => {
              setEditing(true)
            }),
          ]}
          onClose={() => {
            setMenu(null)
          }}
        />
      )}
      {unsubscribing && way !== null && (
        <UnsubscribeDialog
          view={view}
          way={way}
          onClose={() => {
            setUnsubscribing(false)
          }}
        />
      )}
      {editing && (
        <EditActions
          onClose={() => {
            setEditing(false)
          }}
        />
      )}
      <TriagePickers
        actions={actions}
        picker={picker}
        accountPicker={accountPicker}
        into={shared ? triage.accountPickerInto : null}
        onClosePicker={() => {
          closePicker('move')
        }}
        onCloseAccountPicker={() => {
          closePicker('account')
        }}
        // A picker opened from the More menu gives focus back to the More button.
        trigger={overflow.has('move') ? moreButton : trigger}
        accountTrigger={overflow.has('moveToAccount') ? moreButton : accountTrigger}
      />
      {!allowed && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {t('compose.offHint')}
        </p>
      )}
      {muted !== undefined && (
        <p className="text-xs text-muted-foreground">
          {t('mute.isMuted')}
          {!muted.run_filters && ` ${t('mute.runFiltersOff', { account: accountName(account) })}`}
        </p>
      )}
    </div>
  )
}

/** Sets `--action-bar` to the height of the bar while it is `docked`: what the toasts and the page leave free. */
function useDockedHeight(bar: RefObject<HTMLDivElement | null>, docked: boolean): void {
  useLayoutEffect(() => {
    const element = bar.current
    if (!docked || element === null) {
      return
    }
    const root = document.documentElement.style
    const measure = (): void => {
      root.setProperty('--action-bar', `${String(element.offsetHeight)}px`)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      root.removeProperty('--action-bar')
    }
  }, [bar, docked])
}
