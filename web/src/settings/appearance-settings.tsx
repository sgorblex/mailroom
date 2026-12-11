import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp } from 'lucide-react'

import { ACCENTS, DEFAULT_APPEARANCE, DENSITIES, HOMES, MAX_ROW_ACTIONS, MAX_TOUCH_ROW_ACTIONS, READING_PANES, ROW_ACTIONS, SWIPE_ACTIONS, TEXT_SIZES, THEMES, withRowAction, type Appearance, type RowAction, type SelectionAction } from '@/api/auth.ts'
import { apiErrorMessage } from '@/api/http.ts'
import { Button } from '@/components/ui/button.tsx'
import { useAppearance, useAuth } from '@/auth/auth-context.ts'
import { HOME_PAGES, navPages, offeredHome } from '@/auth/nav-pages.ts'
import { DefaultHint } from '@/settings/setting-parts.tsx'
import { RowNote, SaveOutcome, SELECT, SettingRow, SettingRows } from '@/settings/setting-row.tsx'
import { lookOf, setLook, type Look } from '@/theme/look.ts'

type Outcome = { kind: 'idle' } | { kind: 'saved' } | { kind: 'failed'; message: string }

/**
 * What this section chooses: the page the app opens on, the look of the whole page, the density of
 * the mail lists, where a message opens, what swiping a row does and the actions a
 * row shows, over its end and on a touch screen, the order of the actions on selected messages, and
 * whether the single-key shortcuts work.
 */
type Shown = Look & Pick<Appearance, 'home' | 'density' | 'reading_pane' | 'swipe_left' | 'swipe_right' | 'row_actions' | 'touch_row_actions' | 'selection_actions' | 'single_key_shortcuts'>

const SWIPES = [
  ['swipe_left', 'appearance.swipeLeft'],
  ['swipe_right', 'appearance.swipeRight'],
] as const

const shownOf = (appearance: Appearance): Shown => ({
  ...lookOf(appearance),
  home: appearance.home,
  density: appearance.density,
  reading_pane: appearance.reading_pane,
  swipe_left: appearance.swipe_left,
  swipe_right: appearance.swipe_right,
  row_actions: appearance.row_actions,
  touch_row_actions: appearance.touch_row_actions,
  selection_actions: appearance.selection_actions,
  single_key_shortcuts: appearance.single_key_shortcuts,
})

/**
 * The user's home page, theme, accent, text size, density, reading pane, swipe and row actions, the
 * same on every device. A choice shows at once and is saved; a home page the instance does not
 * offer is not one of the options, the one opened instead (`offeredHome`) shown as chosen; when the
 * save fails the saved look comes back and the section says so.
 */
export function AppearanceSettings(): ReactElement {
  const { t } = useTranslation()
  const { appearance, save } = useAppearance()
  const [shown, setShown] = useState<Shown>(() => shownOf(appearance))
  const [saved, setSaved] = useState<Appearance>(appearance)
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' })
  // Choices whose save has not answered yet, and the newest choice: only its answer counts.
  const [pending, setPending] = useState(0)
  const newest = useRef(0)
  const latest = useRef(appearance)
  const { features } = useAuth()
  const offered = new Set<string>(navPages(features, false).map((page) => page.to))
  const homes = HOMES.filter((home) => offered.has(HOME_PAGES[home]))
  if (pending === 0 && saved !== appearance) {
    // The saved look changed (a save answered, or the session was read again): show it. Not while a
    // choice is still being saved, which is what the user wants to see meanwhile.
    setSaved(appearance)
    setShown(shownOf(appearance))
  }
  useEffect(() => {
    latest.current = appearance
  }, [appearance])
  // LookSync puts the saved look on the page whenever it changes; while this section shows another
  // (a choice still being saved), that one wins.
  useEffect(() => {
    setLook(shown)
  }, [shown, appearance])

  async function choose(change: Partial<Shown>): Promise<void> {
    const request = ++newest.current
    setShown({ ...shown, ...change })
    setOutcome({ kind: 'idle' })
    setPending((count) => count + 1)
    try {
      await save(change)
      if (request === newest.current) setOutcome({ kind: 'saved' })
    } catch (failure) {
      if (request === newest.current) {
        setShown(shownOf(latest.current))
        setOutcome({ kind: 'failed', message: apiErrorMessage(failure, t('appearance.saveFailed')) })
      }
    } finally {
      setPending((count) => count - 1)
    }
  }

  return (
    <section aria-labelledby="appearance-settings">
      {/* Named by its page's own title: kept for the section's name, not shown twice. */}
      <h3 id="appearance-settings" className="sr-only">
        {t('appearance.heading')}
      </h3>
      <SettingRows>
        <RowNote className="text-muted-foreground">
          <p id="appearance-intro">{t('appearance.intro')}</p>
        </RowNote>
        <SettingRow
          level={4}
          titleId="appearance-home-title"
          title={<label htmlFor="appearance-home">{t('appearance.home')}</label>}
          description={<DefaultHint id="appearance-home-default" value={t(`appearance.homes.${DEFAULT_APPEARANCE.home}`)} />}
          control={
            <select
              id="appearance-home"
              name="appearance-home"
              aria-describedby="appearance-home-default"
              className={SELECT}
              value={offeredHome(shown.home, features)}
              onChange={(event) => {
                const choice = HOMES.find((home) => home === event.target.value)
                if (choice !== undefined) {
                  void choose({ home: choice })
                }
              }}
            >
              {homes.map((home) => (
                <option key={home} value={home}>
                  {t(`appearance.homes.${home}`)}
                </option>
              ))}
            </select>
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-theme-title"
          title={t('appearance.theme')}
          description={<DefaultHint id="appearance-theme-default" value={t(`appearance.themes.${DEFAULT_APPEARANCE.theme}`)} />}
          control={
            <RadioLine
              name="appearance-theme"
              titleId="appearance-theme-title"
              describedBy="appearance-intro appearance-theme-default"
              values={THEMES}
              value={shown.theme}
              label={(theme) => t(`appearance.themes.${theme}`)}
              onPick={(theme) => void choose({ theme })}
            />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-accent-title"
          title={t('appearance.accent')}
          description={<DefaultHint id="appearance-accent-default" value={t(`appearance.accents.${DEFAULT_APPEARANCE.accent}`)} />}
          control={
            <fieldset
              className="flex flex-wrap gap-2"
              aria-labelledby="appearance-accent-title"
              aria-describedby="appearance-intro appearance-accent-default"
            >
              {ACCENTS.map((accent) => (
                <label key={accent} title={t(`appearance.accents.${accent}`)} className="relative pointer-coarse:p-1.5">
                  <input
                    type="radio"
                    name="appearance-accent"
                    value={accent}
                    aria-label={t(`appearance.accents.${accent}`)}
                    className="peer sr-only"
                    checked={shown.accent === accent}
                    onChange={() => void choose({ accent })}
                  />
                  <span
                    aria-hidden="true"
                    data-accent={accent}
                    className="block size-8 rounded-full border-2 border-transparent bg-primary ring-offset-2 ring-offset-background peer-checked:ring-2 peer-checked:ring-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-ring"
                  />
                </label>
              ))}
            </fieldset>
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-text-size-title"
          title={t('appearance.textSize')}
          description={<DefaultHint id="appearance-text-size-default" value={t(`appearance.textSizes.${DEFAULT_APPEARANCE.text_size}`)} />}
          control={
            <RadioLine
              name="appearance-text-size"
              titleId="appearance-text-size-title"
              describedBy="appearance-intro appearance-text-size-default"
              values={TEXT_SIZES}
              value={shown.text_size}
              label={(size) => t(`appearance.textSizes.${size}`)}
              onPick={(size) => void choose({ text_size: size })}
            />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-density-title"
          title={t('appearance.density')}
          description={<DefaultHint id="appearance-density-default" value={t(`appearance.densities.${DEFAULT_APPEARANCE.density}`)} />}
          control={
            <RadioLine
              name="appearance-density"
              titleId="appearance-density-title"
              describedBy="appearance-density-default"
              values={DENSITIES}
              value={shown.density}
              label={(density) => t(`appearance.densities.${density}`)}
              onPick={(density) => void choose({ density })}
            />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-reading-pane-title"
          title={t('appearance.readingPane')}
          description={
            <>
              <p id="appearance-reading-pane-phones">{t('appearance.readingPanePhones')}</p>
              <DefaultHint
                id="appearance-reading-pane-default"
                value={t(`appearance.readingPanes.${DEFAULT_APPEARANCE.reading_pane}`)}
              />
            </>
          }
          control={
            <RadioLine
              name="appearance-reading-pane"
              titleId="appearance-reading-pane-title"
              describedBy="appearance-reading-pane-phones appearance-reading-pane-default"
              values={READING_PANES}
              value={shown.reading_pane}
              label={(position) => t(`appearance.readingPanes.${position}`)}
              onPick={(position) => void choose({ reading_pane: position })}
            />
          }
        />
        {/* Shown on every device: the choice is the same on each, and a laptop may have a touch screen. */}
        <SettingRow
          level={4}
          titleId="appearance-swipe-title"
          title={t('appearance.swipe')}
          description={
            <>
              <p id="appearance-swipe-touch">{t('appearance.swipeTouch')}</p>
              <DefaultHint
                id="appearance-swipe-default"
                value={t('appearance.swipeDefault', {
                  left: t(`appearance.swipes.${DEFAULT_APPEARANCE.swipe_left}`),
                  right: t(`appearance.swipes.${DEFAULT_APPEARANCE.swipe_right}`),
                })}
              />
            </>
          }
          control={
            <fieldset
              className="flex flex-col gap-2"
              aria-labelledby="appearance-swipe-title"
              aria-describedby="appearance-swipe-touch appearance-swipe-default"
            >
              {SWIPES.map(([side, label]) => (
                <label key={side} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="w-28">{t(label)}</span>
                  <select
                    name={`appearance-${side}`}
                    className={SELECT}
                    value={shown[side]}
                    onChange={(event) => {
                      const choice = SWIPE_ACTIONS.find((action) => action === event.target.value)
                      if (choice !== undefined) {
                        void choose({ [side]: choice })
                      }
                    }}
                  >
                    {SWIPE_ACTIONS.map((action) => (
                      <option key={action} value={action}>
                        {t(`appearance.swipes.${action}`)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </fieldset>
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-row-actions-title"
          title={t('appearance.rowActions')}
          description={
            <>
              <p id="appearance-row-actions-intro">{t('appearance.rowActionsIntro', { max: MAX_ROW_ACTIONS })}</p>
              <DefaultHint
                id="appearance-row-actions-default"
                value={DEFAULT_APPEARANCE.row_actions.map((action) => t(`appearance.rowActionNames.${action}`)).join(', ')}
              />
            </>
          }
          control={
            <RowActionBoxes
              name="appearance-row-actions"
              chosen={shown.row_actions}
              max={MAX_ROW_ACTIONS}
              onChange={(row_actions) => void choose({ row_actions })}
            />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-touch-row-actions-title"
          title={t('appearance.touchRowActions')}
          description={
            <>
              <p id="appearance-touch-row-actions-intro">{t('appearance.touchRowActionsIntro', { max: MAX_TOUCH_ROW_ACTIONS })}</p>
              <DefaultHint
                id="appearance-touch-row-actions-default"
                value={DEFAULT_APPEARANCE.touch_row_actions.map((action) => t(`appearance.rowActionNames.${action}`)).join(', ')}
              />
            </>
          }
          control={
            <RowActionBoxes
              name="appearance-touch-row-actions"
              chosen={shown.touch_row_actions}
              max={MAX_TOUCH_ROW_ACTIONS}
              onChange={(touch_row_actions) => void choose({ touch_row_actions })}
            />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-selection-actions-title"
          title={t('appearance.selectionActions')}
          description={
            <>
              <p id="appearance-selection-actions-intro">{t('appearance.selectionActionsIntro')}</p>
              <DefaultHint
                id="appearance-selection-actions-default"
                value={DEFAULT_APPEARANCE.selection_actions.map((action) => t(`appearance.selectionActionNames.${action}`)).join(', ')}
              />
            </>
          }
          control={
            <SelectionOrder order={shown.selection_actions} onChange={(selection_actions) => void choose({ selection_actions })} />
          }
        />
        <SettingRow
          level={4}
          titleId="appearance-single-keys-title"
          title={t('appearance.singleKeys')}
          description={
            <>
              <p id="appearance-single-keys-intro">{t('appearance.singleKeysIntro')}</p>
              <DefaultHint
                id="appearance-single-keys-default"
                value={t(DEFAULT_APPEARANCE.single_key_shortcuts ? 'appearance.singleKeysOn' : 'appearance.singleKeysOff')}
              />
            </>
          }
          control={
            <RadioLine
              name="appearance-single-keys"
              titleId="appearance-single-keys-title"
              describedBy="appearance-single-keys-intro appearance-single-keys-default"
              values={['on', 'off']}
              value={shown.single_key_shortcuts ? 'on' : 'off'}
              label={(choice) => t(choice === 'on' ? 'appearance.singleKeysOn' : 'appearance.singleKeysOff')}
              onPick={(choice) => void choose({ single_key_shortcuts: choice === 'on' })}
            />
          }
        />
        {outcome.kind !== 'idle' && (
          <RowNote>
            <SaveOutcome outcome={outcome} saved={t('appearance.saved')} />
          </RowNote>
        )}
      </SettingRows>
    </section>
  )
}

/** Which actions a message row shows, `max` at most, described by the setting's title, `-intro` and `-default`. */
function RowActionBoxes({
  name,
  chosen,
  max,
  onChange,
}: {
  name: string
  chosen: readonly RowAction[]
  max: number
  onChange: (chosen: RowAction[]) => void
}): ReactElement {
  const { t } = useTranslation()
  return (
    <fieldset
      className="flex flex-wrap gap-x-4"
      aria-labelledby={`${name}-title`}
      aria-describedby={`${name}-intro ${name}-default`}
    >
      {ROW_ACTIONS.map((action) => {
        const checked = chosen.includes(action)
        return (
          <label
            key={action}
            className="flex min-h-9 items-center gap-2 text-sm has-disabled:text-muted-foreground pointer-coarse:min-h-11"
          >
            <input
              type="checkbox"
              name={name}
              value={action}
              checked={checked}
              disabled={!checked && chosen.length >= max}
              onChange={() => {
                onChange(withRowAction(chosen, action, !checked))
              }}
            />
            {t(`appearance.rowActionNames.${action}`)}
          </label>
        )
      })}
    </fieldset>
  )
}

/** The actions on selected messages in the user's order, each with a button to move it up and one down. */
function SelectionOrder({
  order,
  onChange,
}: {
  order: readonly SelectionAction[]
  onChange: (order: SelectionAction[]) => void
}): ReactElement {
  const { t } = useTranslation()
  function move(from: number, to: number): void {
    const next = [...order]
    const [moved] = next.splice(from, 1)
    if (moved !== undefined && to >= 0 && to < order.length) {
      next.splice(to, 0, moved)
      onChange(next)
    }
  }
  return (
    <ol
      className="flex w-full max-w-sm flex-col text-sm"
      aria-labelledby="appearance-selection-actions-title"
      aria-describedby="appearance-selection-actions-intro appearance-selection-actions-default"
    >
      {order.map((action, at) => {
        const name = t(`appearance.selectionActionNames.${action}`)
        return (
          <li key={action} className="flex items-center gap-1">
            <span className="w-6 shrink-0 text-muted-foreground tabular-nums">{at + 1}.</span>
            <span className="min-w-0 flex-1">{name}</span>
            {(
              [
                ['moveUp', ArrowUp, at - 1, at === 0],
                ['moveDown', ArrowDown, at + 1, at === order.length - 1],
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

/** A row's choices as radio buttons in a line, named by the row's title. */
function RadioLine<V extends string>({
  name,
  titleId,
  describedBy,
  values,
  value,
  label,
  onPick,
}: {
  name: string
  titleId: string
  describedBy?: string
  values: readonly V[]
  value: V
  label: (value: V) => string
  onPick: (value: V) => void
}): ReactElement {
  return (
    <fieldset className="flex flex-wrap gap-x-4" aria-labelledby={titleId} aria-describedby={describedBy}>
      {values.map((each) => (
        <label key={each} className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11">
          <input
            type="radio"
            name={name}
            value={each}
            checked={value === each}
            onChange={() => {
              onPick(each)
            }}
          />
          {label(each)}
        </label>
      ))}
    </fieldset>
  )
}
