import { createElement, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { MoreHorizontal, X } from 'lucide-react'

import type { AccountId } from '@/api/accounts.ts'
import { useAccountName } from '@/accounts/accounts-context.ts'
import type { MailFolder } from '@/api/mail.ts'
import { useAppearance } from '@/auth/auth-context.ts'
import { useBackCloses, type SheetClose } from '@/components/ui/back-closes.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu } from '@/components/ui/menu.tsx'
import { Sheet } from '@/components/ui/sheet.tsx'
import { MD_QUERY, useMediaQuery, usePhoneAtOpen } from '@/lib/media-query.ts'
import { titleWithKey, useSingleKeys } from '@/lib/single-keys.ts'
import { cn } from '@/lib/utils.ts'

import { useOverflow } from './action-overflow.ts'
import { listedActions, triageMenuItem, triageShortcut, unavailableReason, type ActionContext, type MailAction } from './action-registry.ts'
import { useCompose } from './compose-context.ts'
import { EditActions } from './edit-actions.tsx'
import { editActionsItem } from './edit-actions-item.ts'
import { MAIL_NS } from './i18n.ts'
import { useMailLayout } from './mail-layout.ts'
import { MoveForGoodDialog, MovePicker } from './move-picker.tsx'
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
 * Each button names its keyboard shortcut. On a phone (or in the split view, whose list is as
 * narrow), where an icon says too little and a title never shows, a labelled More button opens
 * every action by name in a menu, then Edit actions… (`EditActions`), and the icons that do not fit
 * beside it are left out, the last of that order first.
 */
export function Toolbar({ className }: { className?: string }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const triage = useTriage()
  const singleKeys = useSingleKeys()
  const actions = useTriageActions()
  const compose = useCompose()
  const trigger = useRef<HTMLButtonElement>(null)
  const uGoesBack = useUGoesBack()
  const selecting = triage.selection.size > 0 && actions.targets.length > 0
  const picker = selecting && triage.picker
  const split = useMailLayout() === 'split'
  const phone = !useMediaQuery(MD_QUERY, true) || split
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

  // With nothing to show it stays, for the question a row's own picker leaves open (`TriagePickers`).
  const empty = !triage.selectMode && triage.outcome === null
  const context: ActionContext = {
    actions,
    message: null,
    account: null,
    compose,
    // The toolbar's button opens and closes the picker.
    openPicker: () => {
      setFromMenu(false)
      triage.setPicker(!picker)
    },
  }
  return (
    <div className={empty ? 'contents' : cn('flex flex-col gap-2', className)}>
      {triage.selectMode && (
        <div
          ref={row}
          role="group"
          aria-label={t('triage.selectionLabel')}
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
              shortcuts={singleKeys}
              picker={picker}
              trigger={trigger}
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
                  openPicker: () => {
                    context.openPicker()
                    setFromMenu(true)
                  },
                },
                // A phone has no keys to name.
                { shortcuts: false, uGoesBack },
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
      {/* Kept with nothing selected: a row's own picker leaves its question open once it closes. */}
      <TriagePickers
        actions={actions}
        open={picker}
        into={triage.pickerInto}
        onClose={() => {
          triage.setPicker(false)
        }}
        // A picker chosen from the More menu gives focus back to the More button.
        trigger={fromMenu ? moreButton : trigger}
      />
      {triage.outcome !== null && <OutcomeNotice outcome={triage.outcome} onDismiss={triage.dismissOutcome} />}
    </div>
  )
}

/**
 * `listed`, the registry's quick actions for `context`, as icon buttons naming their shortcuts where
 * `shortcuts` (the keys act on these buttons' targets); the move picker's button says whether it is open.
 * Each button carries its action's id (`data-action`); those in `overflow` are hidden, kept in
 * place for their width and their focus.
 */
export function TriageButtons({
  listed,
  context,
  shortcuts,
  picker,
  trigger,
  overflow,
}: {
  listed: readonly MailAction[]
  context: ActionContext
  shortcuts: boolean
  picker: boolean
  trigger: Ref<HTMLButtonElement>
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
            ref={action.picker === true ? trigger : undefined}
            action={action.id}
            hidden={overflow?.has(action.id) === true}
            label={t(action.label(context))}
            shortcut={triageShortcut(action, shortcuts, uGoesBack)}
            unavailable={reason === null ? undefined : t(reason)}
            expanded={action.picker === true ? picker : undefined}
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

const accountsOf = (actions: TriageActions): AccountId[] => [...new Set(actions.targets.map((target) => target.account_id))]

/**
 * The move picker on `actions`' targets, while `open` (on `into` where a drop opened it), and the
 * confirmation of a move that deletes the originals for good. Closing the picker puts focus back
 * on its button, unless focus went somewhere else.
 */
export function TriagePickers({
  actions,
  open,
  into,
  onClose,
  trigger,
}: {
  actions: TriageActions
  open: boolean
  into: Destination | null
  onClose: () => void
  trigger: RefObject<HTMLButtonElement | null>
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const shown = open && (actions.moveChoices !== null || actions.otherAccounts !== null)
  const wasShown = useRef(false)
  // A move to another account that deletes the originals for good, waiting for the user's yes.
  // It keeps the actions of the choice: closing the picker brings back the selection a row's menu
  // set aside (`openPickerFor`), whose messages are not the ones asked about.
  const [forGood, setForGood] = useState<{ actions: TriageActions; account: AccountId; folder: MailFolder } | null>(null)
  const from = accountsOf(actions)
  const [own] = from

  useEffect(() => {
    if (
      wasShown.current &&
      !shown &&
      forGood === null &&
      (document.activeElement === null || document.activeElement === document.body)
    ) {
      trigger.current?.focus()
    }
    wasShown.current = shown
  }, [shown, forGood, trigger])

  return (
    <>
      {shown && (
        <PickerFrame
          // A drop on another folder opens it anew there.
          key={into === null ? '' : `${String(into.account)} ${into.folder.path}`}
          label={t('triage.moveTo')}
          onClose={onClose}
        >
          {(close) => (
            <MovePicker
              own={from.length === 1 && own !== undefined ? own : null}
              folders={actions.moveChoices}
              others={actions.otherAccounts}
              into={into}
              onMove={(folder) => {
                close(() => {
                  actions.move(folder)
                })
              }}
              onMoveToAccount={(account, folder, removal) => {
                close(() => {
                  if (removal === 'delete') {
                    setForGood({ actions, account, folder })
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
          count={forGood.actions.targets.length}
          from={accountsOf(forGood.actions)}
          account={forGood.account}
          folder={forGood.folder}
          onCancel={() => {
            setForGood(null)
          }}
          onConfirm={() => {
            setForGood(null)
            forGood.actions.moveToAccount(forGood.account, forGood.folder, 'delete')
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
      aria-disabled={unavailable !== undefined}
      // A finger's size on a touch screen.
      className={cn('pointer-coarse:size-11', unavailable !== undefined && 'opacity-50')}
      aria-haspopup={expanded === undefined ? undefined : 'dialog'}
      aria-expanded={expanded}
      onClick={() => {
        if (unavailable === undefined) {
          onClick()
        }
      }}
    >
      {children}
    </Button>
  )
}

/**
 * The frame of the toolbar's picker, `label` naming it: inline under the toolbar, a dropdown, or on a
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
