import { useEffect, useId, useRef, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { ToolGroup } from '@/api/oauth.ts'
import {
  groupLabel,
  sectionNames,
  sectionOf,
  toggledChoice,
  toggledSection,
  type GroupSection,
} from '@/oauth/group-choice.ts'

/**
 * The tool groups an app may use, one checkbox each, labelled and described in the user's
 * language. A group is disabled until the groups it requires are checked. Those that only read and
 * those that change things each have a box for all of them; those that ask first have none.
 */
export function GroupChoices({
  groups,
  chosen,
  onChange,
  disabled = false,
}: {
  groups: readonly ToolGroup[]
  chosen: readonly string[]
  onChange: (chosen: string[]) => void
  disabled?: boolean
}): ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const boxes = (section: GroupSection): ReactElement[] =>
    groups
      .filter((group) => sectionOf(group) === section)
      .map((group) => (
        <GroupBox
          key={group.name}
          group={group}
          chosen={chosen}
          onToggle={(checked) => {
            onChange(toggledChoice(groups, chosen, group.name, checked))
          }}
        />
      ))
  const oneByOne = boxes('one_by_one')
  return (
    <fieldset className="flex flex-col gap-4" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">{t('toolGroups.legend')}</legend>
      {(['reading', 'changes'] as const).map((section) => {
        const listed = boxes(section)
        return (
          listed.length > 0 && (
            <div key={section} className="flex flex-col gap-2">
              <AllBox
                label={t(`toolGroups.all.${section}`)}
                names={sectionNames(groups, section)}
                chosen={chosen}
                onToggle={(checked) => {
                  onChange(toggledSection(groups, chosen, section, checked))
                }}
              />
              <div className="flex flex-col gap-2 pl-6">{listed}</div>
            </div>
          )
        )
      })}
      {oneByOne.length > 0 && (
        <div
          role="group"
          aria-labelledby={`${id}-one-by-one`}
          aria-describedby={`${id}-one-by-one-hint`}
          className="flex flex-col gap-2"
        >
          <div className="text-sm">
            <p id={`${id}-one-by-one`} className="font-medium">
              {t('toolGroups.oneByOne')}
            </p>
            <p id={`${id}-one-by-one-hint`} className="text-xs text-muted-foreground">
              {t('toolGroups.oneByOneHint')}
            </p>
          </div>
          <div className="flex flex-col gap-2 pl-6">{oneByOne}</div>
        </div>
      )}
    </fieldset>
  )
}

/** The box for a whole section: checked with all of `names` chosen, mixed with some. */
function AllBox({
  label,
  names,
  chosen,
  onToggle,
}: {
  label: string
  names: readonly string[]
  chosen: readonly string[]
  onToggle: (checked: boolean) => void
}): ReactElement {
  const box = useRef<HTMLInputElement>(null)
  const count = names.filter((name) => chosen.includes(name)).length
  const all = names.length > 0 && count === names.length
  const some = count > 0 && !all

  useEffect(() => {
    if (box.current !== null) {
      box.current.indeterminate = some
    }
  }, [some])

  return (
    <label className="flex items-start gap-2 text-sm font-medium">
      <input
        ref={box}
        type="checkbox"
        className="mt-1"
        checked={all}
        disabled={names.length === 0}
        onChange={(event) => {
          onToggle(event.target.checked)
        }}
      />
      {label}
    </label>
  )
}

function GroupBox({
  group,
  chosen,
  onToggle,
}: {
  group: ToolGroup
  chosen: readonly string[]
  onToggle: (checked: boolean) => void
}): ReactElement {
  const { t } = useTranslation()
  const id = useId()
  const missing = group.requires.filter((required) => !chosen.includes(required))
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1"
        checked={chosen.includes(group.name)}
        disabled={missing.length > 0}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        onChange={(event) => {
          onToggle(event.target.checked)
        }}
      />
      <span className="flex flex-col">
        <span id={`${id}-label`}>{groupLabel(t, group.name)}</span>
        <span id={`${id}-description`} className="text-xs text-muted-foreground">
          {t(`toolGroups.${group.name}.description`, { defaultValue: group.description })}
          {missing.length > 0 &&
            ` ${t('toolGroups.needs', {
              groups: missing.map((name) => groupLabel(t, name)).join(', '),
            })}`}
        </span>
      </span>
    </label>
  )
}
