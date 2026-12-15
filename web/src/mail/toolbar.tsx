import { createElement, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { MoreHorizontal, X } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import { useAccountName } from '@/accounts/accounts-context.ts'
import type { MailFolder, MoveRemoval } from '@/api/mail.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { useBackCloses, type SheetClose } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu } from '@/components/ui/menu.tsx'
import { Sheet } from '@/components/ui/sheet.tsx'
import { MD_QUERY, useMediaQuery, usePhoneAtOpen } from '@/lib/media-query.ts'
import { titleWithKey, useSingleKeys } from '@/lib/single-keys.ts'
import { cn } from '@/lib/utils.ts'

import { AccountMovePicker, MoveForGoodDialog } from './account-move-picker.tsx'
import { useOverflow } from './action-overflow.ts'
import { listedActions, triageMenuItem, triageShortcut, unavailableReason, type ActionContext, type MailAction } from './action-registry.ts'
import { useCompose } from './compose-context.ts'
import { EditActions } from './edit-actions.tsx'
import { editActionsItem } from './edit-actions-item.ts'
import { folderOption } from './folder-options.ts'
import { FolderSearch } from './folder-search.tsx'
import { systemContainers } from './folder-tree.ts'
import { MAIL_NS } from './i18n.ts'
import { useUGoesBack } from './reading-pane.ts'
import { inOrder, quickActionIds } from './quick-action-order.ts'
import { folderName, mailCodeMessage, mailErrorMessage } from './messages.ts'
import { useTriageActions, type TriageActions } from './triage-actions.ts'
import { failureKey, isSameFolder, loadedFolders, useTriage, type Action, type Destination, type Outcome } from './triage-context.ts'

/** `not_found` of a batch: messages that left the folder since the list was read. */
const GONE = 'triage.gone'
/** The live regions' ids, which the notice's Dismiss button is described by (one mail screen at a time). */
const STATUS_ID = 'triage-outcome-status'
const ALERT_ID = 'triage-outcome-alert'

/**
 * In select mode, its way out (as Escape), how many are selected and the actions on the selection
 * in the user's order of the quick actions (`appearance.quick_actions`, which the open message's
 * bar, `MessageActions`, follows too), with what the last action did when it did not
 * go through in full (shown here, announced by `OutcomeAnnouncer`; one that did is the toast's).
 * Each button names its keyboard shortcut. On a phone, where an icon says too little and a title
 * never shows, a labelled More button opens every action by name in the bottom-sheet menu, then
 * Edit actions… (`EditActions`), and the icons that do not fit beside it are left out, the last of
 * that order first.
 */
export function Toolbar({ className }: { className?: string }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const singleKeys = useSingleKeys()
  const actions = useTriageActions()
  const compose = useCompose()
  const trigger = useRef<HTMLButtonElement>(null)
  const accountTrigger = useRef<HTMLButtonElement>(null)
  const uGoesBack = useUGoesBack()
  const selecting = triage.selection.size > 0 && actions.targets.length > 0
  const picker = selecting && triage.picker
  const accountPicker = selecting && triage.accountPicker
  const phone = !useMediaQuery(MD_QUERY, true)
  const row = useRef<HTMLDivElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  // The More button the menu is open under.
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  // Whether the open picker was chosen from the More menu, which then takes focus back.
  const [fromMenu, setFromMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const count =
    actions.matching !== null ? t('matching.selected', { count: actions.matching }) : t('triage.selected', { count: triage.selection.size })
  const { quick_actions } = useAppearance().appearance
  const order = useMemo(() => quickActionIds(quick_actions), [quick_actions])
  const lastFirst = useMemo(() => [...order].reverse(), [order])
  const listed = selecting
    ? inOrder(listedActions('triage', { actions, message: null, account: null, compose, openPicker: () => undefined }), order)
    : []
  const overflow = useOverflow(row, phone ? `${listed.map((action) => action.id).join(' ')} ${count}` : '', phone, lastFirst)
  const hidden = phone ? overflow : undefined
  if (menu !== null && !(phone && selecting)) {
    setMenu(null)
  }

  if (!triage.selectMode && triage.outcome === null) {
    return null
  }
  const context: ActionContext = {
    actions,
    message: null,
    account: null,
    compose,
    // The toolbar's buttons open and close their pickers.
    openPicker: (kind) => {
      setFromMenu(false)
      if (kind === 'move') {
        triage.setPicker(!picker)
      } else {
        triage.setAccountPicker(!accountPicker)
      }
    },
  }
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {triage.selectMode && (
        <div
          ref={row}
          role="group"
          aria-label={t('triage.selectionLabel')}
          aria-busy={triage.busy}
          className={cn('flex items-center gap-1', !phone && 'flex-wrap')}
        >
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('triage.exitSelectMode')}
            title={`${t('triage.exitSelectMode')} (${t('shortcuts.escapeKey')})`}
            aria-keyshortcuts="Escape"
            className="pointer-coarse:size-11"
            onClick={() => {
              triage.setSelectMode(false)
            }}
          >
            <X aria-hidden="true" />
          </Button>
          <span data-slack className="mr-auto shrink-0 text-sm whitespace-nowrap text-muted-foreground">{count}</span>
          {selecting && (
            <TriageButtons
              listed={listed}
              context={context}
              busy={triage.busy}
              shortcuts={singleKeys}
              picker={picker}
              accountPicker={accountPicker}
              trigger={trigger}
              accountTrigger={accountTrigger}
              overflow={hidden}
            />
          )}
          {selecting && phone && (
            <Button
              ref={moreButton}
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 pointer-coarse:min-h-11"
              aria-haspopup="menu"
              aria-expanded={menu !== null}
              // The menu's click-outside does not see this press: a second tap closes the menu.
              onPointerDown={(event) => {
                event.stopPropagation()
              }}
              onClick={(event) => {
                setMenu(menu === null ? event.currentTarget : null)
              }}
            >
              <MoreHorizontal aria-hidden="true" />
              {t('triage.more')}
            </Button>
          )}
        </div>
      )}
      {menu !== null && (
        <Menu
          label={t('triage.moreLabel')}
          heading={count}
          anchor={menu}
          items={[
            ...listed.map((action) =>
              triageMenuItem(
                t,
                action,
                {
                  ...context,
                  openPicker: (kind) => {
                    context.openPicker(kind)
                    setFromMenu(true)
                  },
                },
                // A phone has no keys to name.
                { busy: () => triage.busy, shortcuts: false, uGoesBack },
              ),
            ),
            editActionsItem(t, () => {
              setEditing(true)
            }),
          ]}
          onClose={() => {
            setMenu(null)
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
      {selecting && (
        <TriagePickers
          actions={actions}
          picker={picker}
          accountPicker={accountPicker}
          into={triage.accountPickerInto}
          onClosePicker={() => {
            triage.setPicker(false)
          }}
          onCloseAccountPicker={() => {
            triage.setAccountPicker(false)
          }}
          // A picker chosen from the More menu gives focus back to the More button.
          trigger={fromMenu ? moreButton : trigger}
          accountTrigger={fromMenu ? moreButton : accountTrigger}
        />
      )}
      {triage.outcome !== null && <OutcomeNotice outcome={triage.outcome} onDismiss={triage.dismissOutcome} />}
    </div>
  )
}

/**
 * `listed`, the registry's quick actions for `context`, as icon buttons naming their shortcuts where
 * `shortcuts` (the keys act on these buttons' targets); a picker's button says whether it is open.
 * While `busy`, the triage ones wait.
 * Each button carries its action's id (`data-action`); those in `overflow` are hidden, kept in
 * place for their width and their focus.
 */
export function TriageButtons({
  listed,
  context,
  busy,
  shortcuts,
  picker,
  accountPicker,
  trigger,
  accountTrigger,
  overflow,
}: {
  listed: readonly MailAction[]
  context: ActionContext
  busy: boolean
  shortcuts: boolean
  picker: boolean
  accountPicker: boolean
  trigger: Ref<HTMLButtonElement>
  accountTrigger: Ref<HTMLButtonElement>
  overflow?: ReadonlySet<string>
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const uGoesBack = useUGoesBack()
  return (
    <>
      {listed.map((action) => {
        const reason = unavailableReason(action, context)
        return (
          <ToolButton
            key={action.id}
            ref={action.picker === 'move' ? trigger : action.picker === 'account' ? accountTrigger : undefined}
            action={action.id}
            hidden={overflow?.has(action.id) === true}
            label={t(action.label(context))}
            shortcut={triageShortcut(action, shortcuts, uGoesBack)}
            disabled={busy && action.group === 'triage'}
            unavailable={reason === null ? undefined : t(reason)}
            expanded={action.picker === 'move' ? picker : action.picker === 'account' ? accountPicker : undefined}
            onClick={() => {
              action.run(context)
            }}
          >
            {createElement(action.icon(context), { 'aria-hidden': true })}
          </ToolButton>
        )
      })}
    </>
  )
}

/**
 * The move picker and the account move picker on `actions`' targets, while open (the account one
 * on `into` where a drop opened it), and the confirmation of a move that deletes the originals for
 * good. Closing a picker puts focus back on its button, unless focus went somewhere else.
 */
export function TriagePickers({
  actions,
  picker,
  accountPicker,
  into,
  onClosePicker,
  onCloseAccountPicker,
  trigger,
  accountTrigger,
}: {
  actions: TriageActions
  picker: boolean
  accountPicker: boolean
  into: Destination | null
  onClosePicker: () => void
  onCloseAccountPicker: () => void
  trigger: RefObject<HTMLButtonElement | null>
  accountTrigger: RefObject<HTMLButtonElement | null>
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const showPicker = picker && actions.moveChoices !== null
  const showAccountPicker = accountPicker && actions.otherAccounts !== null
  const pickerWasOpen = useRef(false)
  const accountPickerWasOpen = useRef(false)
  // A move to another account that deletes the originals for good, waiting for the user's yes.
  const [forGood, setForGood] = useState<{ account: AccountId; folder: MailFolder } | null>(null)

  useEffect(() => {
    if (pickerWasOpen.current && !showPicker && (document.activeElement === null || document.activeElement === document.body)) {
      trigger.current?.focus()
    }
    pickerWasOpen.current = showPicker
  }, [showPicker, trigger])
  useEffect(() => {
    if (
      accountPickerWasOpen.current &&
      !showAccountPicker &&
      forGood === null &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      accountTrigger.current?.focus()
    }
    accountPickerWasOpen.current = showAccountPicker
  }, [showAccountPicker, forGood, accountTrigger])

  return (
    <>
      {showPicker && actions.moveChoices !== null && (
        <PickerFrame label={t('triage.moveTo')} onClose={onClosePicker}>
          {(close) => (
            <MovePicker
              folders={actions.moveChoices ?? []}
              onChoose={(folder) => {
                close(() => {
                  actions.move(folder)
                })
              }}
            />
          )}
        </PickerFrame>
      )}
      {showAccountPicker && actions.otherAccounts !== null && (
        <PickerFrame
          // A drop on another folder opens it anew there.
          key={into === null ? '' : `${String(into.account)} ${into.folder.path}`}
          label={t('triage.moveToAccountTitle')}
          onClose={onCloseAccountPicker}
        >
          {(close) => (
            <AccountMovePicker
              accounts={actions.otherAccounts ?? []}
              into={into}
              onChoose={(account: AccountId, folder: MailFolder, removal: MoveRemoval) => {
                close(() => {
                  if (removal === 'delete') {
                    setForGood({ account, folder })
                  } else {
                    actions.moveToAccount(account, folder, removal)
                  }
                })
              }}
            />
          )}
        </PickerFrame>
      )}
      {forGood !== null && (
        <MoveForGoodDialog
          count={actions.targets.length}
          from={[...new Set(actions.targets.map((target) => target.account_id))]}
          account={forGood.account}
          folder={forGood.folder}
          onCancel={() => {
            setForGood(null)
          }}
          onConfirm={() => {
            setForGood(null)
            actions.moveToAccount(forGood.account, forGood.folder, 'delete')
          }}
        />
      )}
    </>
  )
}

/** A toolbar action; `unavailable`, the reason it cannot be done here, greys it out and says why. */
function ToolButton({
  action,
  hidden,
  label,
  shortcut,
  disabled,
  unavailable,
  expanded,
  onClick,
  ref,
  children,
}: {
  action: string
  hidden: boolean
  label: string
  shortcut: string | undefined
  disabled: boolean
  unavailable?: string
  expanded?: boolean
  onClick: () => void
  ref?: Ref<HTMLButtonElement>
  children: ReactNode
}): ReactElement {
  const named = titleWithKey(label, shortcut)
  return (
    <Button
      ref={ref}
      data-action={action}
      hidden={hidden}
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={unavailable === undefined ? named : `${named}: ${unavailable}`}
      aria-keyshortcuts={unavailable === undefined ? shortcut : undefined}
      aria-disabled={disabled || unavailable !== undefined}
      // A finger's size on a touch screen.
      className={cn('pointer-coarse:size-11', unavailable !== undefined && 'opacity-50')}
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      onClick={() => {
        if (!disabled && unavailable === undefined) {
          onClick()
        }
      }}
    >
      {children}
    </Button>
  )
}

/**
 * A picker of the toolbar's, `label` naming it: inline under the toolbar, a dropdown, or on a
 * phone (as the window was when it opened) a sheet over the whole screen that Back closes. Its content takes `close`, which closes the
 * picker and then runs what a choice does.
 */
function PickerFrame({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: (close: SheetClose) => ReactNode
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const phone = usePhoneAtOpen()
  // The desktop's close: no history entry, but once only, as the sheet's.
  const plain = useBackCloses(onClose, false)
  if (phone) {
    // The whole screen: a long list of folders, searched from its top.
    return (
      <Sheet label={label} full={{ closeLabel: t('triage.closePicker') }} onClose={onClose}>
        {(close) => <div className="flex min-h-0 flex-1 flex-col gap-1 pb-2">{children(close)}</div>}
      </Sheet>
    )
  }
  return (
    // Escape in its search box (which the screen's keys leave alone) closes it, once the box is empty.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      role="dialog"
      aria-label={label}
      className="flex flex-col gap-1 rounded-lg border p-2"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          plain()
        }
      }}
    >
      {children(plain)}
    </div>
  )
}

function MovePicker({
  folders,
  onChoose,
}: {
  folders: MailFolder[]
  onChoose: (folder: MailFolder) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const containers = systemContainers(folders)
  if (folders.length === 0) {
    return <p className="px-2 text-sm text-muted-foreground">{t('triage.noFolders')}</p>
  }
  return (
    <FolderSearch
      label={t('triage.moveTo')}
      options={folders.map((folder) => folderOption(folder.path, folder.delimiter, folder.role === null ? null : folderName(t, folder), containers))}
      className="max-h-80 in-data-sheet:max-h-none in-data-sheet:flex-1"
      onChoose={(option) => {
        const folder = folders.find((each) => each.path === option.id)
        if (folder !== undefined) {
          onChoose(folder)
        }
      }}
    />
  )
}

function doneMessage(t: TFunction, accountName: (id: AccountId) => string, action: Action, count: number): string {
  switch (action.kind) {
    case 'archive':
      return t('triage.archived', { count })
    case 'junk':
      return t('triage.reported', { count })
    case 'trash':
      return t('triage.trashed', { count })
    case 'move':
      return t('triage.moved', { count, folder: folderName(t, action.folder) })
    case 'moveToAccount':
      return t(action.removal === 'delete' ? 'triage.movedToAccountForGood' : 'triage.movedToAccount', {
        count,
        account: accountName(action.account),
        folder: folderName(t, action.folder),
      })
    case 'flag':
      if (action.change.flagged !== undefined) {
        return action.change.flagged ? t('triage.starred', { count }) : t('triage.unstarred', { count })
      }
      if (action.change.handled !== undefined) {
        return action.change.handled ? t('triage.markedHandled', { count }) : t('triage.unmarkedHandled', { count })
      }
      return action.change.seen === true ? t('triage.markedRead', { count }) : t('triage.markedUnread', { count })
  }
}

/** What an action that went through in full did, in words: the toast's message. */
export function DoneMessage({ action, count }: { action: Action; count: number }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const accountName = useAccountName()
  return <>{doneMessage(t, accountName, action, count)}</>
}

function failedOutcome(outcome: Outcome): boolean {
  return outcome.kind === 'refused' || outcome.failures.length > 0
}

/** What the last action did, in words: for the notice and for the live regions alike. */
function OutcomeText({ outcome }: { outcome: Outcome }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const { folders } = useTriage()
  const accountName = useAccountName()
  // A failed group's folder as the sidebar names it, once its account's folders are known.
  const nameOf = (account: AccountId, path: string): string => {
    const folder = loadedFolders(folders[account])?.find((each) => isSameFolder(each.path, path))
    return folder === undefined ? path : folderName(t, folder)
  }
  if (outcome.kind === 'refused') {
    return <p>{mailErrorMessage(t, outcome.error, t('triage.failed'), GONE)}</p>
  }
  return (
    <>
      {outcome.count > 0 && <p>{doneMessage(t, accountName, outcome.action, outcome.count)}</p>}
      {outcome.failures.length > 0 && (
        <>
          <p className="font-medium">{t('triage.partial')}</p>
          <ul className="flex flex-col gap-0.5">
            {outcome.failures.map((failure) => (
              <li key={failureKey(failure)}>
                {t('list.failedFolder', {
                  account: accountName(failure.account),
                  folder: nameOf(failure.account, failure.folder),
                  reason:
                    failure.inBoth !== undefined && outcome.action.kind === 'moveToAccount'
                      ? t('triage.inBoth', { count: failure.inBoth, account: accountName(outcome.action.account) })
                      : mailCodeMessage(t, failure.code, GONE),
                })}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  )
}

/** The notice as seen; screen readers hear it from `OutcomeAnnouncer` instead. */
function OutcomeNotice({ outcome, onDismiss }: { outcome: Outcome; onDismiss: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-lg border p-2 text-sm',
        failedOutcome(outcome) && 'border-destructive/40',
      )}
    >
      <div aria-hidden="true" className="flex min-w-0 flex-1 flex-col gap-1">
        <OutcomeText outcome={outcome} />
      </div>
      {/* The text above is hidden from screen readers: the live region holding it describes the button. */}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t('triage.dismiss')}
        aria-describedby={failedOutcome(outcome) ? ALERT_ID : STATUS_ID}
        onClick={onDismiss}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  )
}

/**
 * The last action's outcome for screen readers: two live regions mounted for as long as the mail
 * screen is, whose text alone changes (a region inserted together with its text is often not
 * announced). A failure goes to the assertive one.
 */
export function OutcomeAnnouncer(): ReactElement {
  const { outcome } = useTriage()
  const failed = outcome !== null && failedOutcome(outcome)
  return (
    <>
      <div id={STATUS_ID} role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {outcome !== null && !failed && <OutcomeText outcome={outcome} />}
      </div>
      <div id={ALERT_ID} role="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {outcome !== null && failed && <OutcomeText outcome={outcome} />}
      </div>
    </>
  )
}
