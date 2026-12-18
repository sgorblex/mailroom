import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import { MAX_TAG_CHANGE, type Tag } from '@/api/tags.ts'
import { Button } from '@/components/ui/button.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { MAIL_NS } from './i18n.ts'
import { TagChip } from './tag-chips.tsx'
import { heldBy, tagChange, type Held } from './tags.ts'

/**
 * A tag's box: ticked, cleared, or mixed where some of the messages hold it (`mixed`), which a
 * click goes back to after ticked and cleared.
 */
function TagBox({ tag, state, mixed, onChange }: { tag: Tag; state: Held; mixed: boolean; onChange: (next: Held) => void }): ReactElement {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current !== null) {
      box.current.indeterminate = state === 'some'
    }
  }, [state])
  return (
    <label className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-accent">
      <input
        ref={box}
        type="checkbox"
        className="size-4"
        checked={state === 'all'}
        onChange={() => {
          onChange(state === 'all' ? 'none' : state === 'none' && mixed ? 'some' : 'all')
        }}
      />
      <TagChip tag={tag} />
    </label>
  )
}

/**
 * The picker of tags for messages: each tag ticked where every message holds it, mixed where some
 * do; Apply adds and takes off what the user changed. *Manage tags* opens *Settings › Tags*.
 */
export function TagDialog({
  tags,
  held,
  onApply,
  onCancel,
}: {
  tags: readonly Tag[]
  /** Each message's tags. */
  held: readonly (readonly number[])[]
  onApply: (change: { add: number[]; remove: number[] }) => void
  onCancel: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const navigate = useNavigate()
  // What the messages hold, again once the tags are read; the user's choices on top of it.
  const before = heldBy(tags, held)
  const [chosen, setChosen] = useState<ReadonlyMap<number, Held>>(new Map())
  const change = tagChange(before, new Map([...before, ...chosen]))
  const count = change.add.length + change.remove.length
  const tooMany = count > MAX_TAG_CHANGE
  return (
    <ResponsiveDialog label={t('tags.pickTitle')} onCancel={onCancel}>
      {(close) => (
        <div className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t('tags.pickTitle')}</h2>
          {tags.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('tags.none')}</p>
          ) : (
            <fieldset className="flex max-h-80 flex-col overflow-y-auto">
              <legend className="sr-only">{t('tags.pickTitle')}</legend>
              {tags.map((tag) => (
                <TagBox
                  key={tag.id}
                  tag={tag}
                  state={chosen.get(tag.id) ?? before.get(tag.id) ?? 'none'}
                  mixed={before.get(tag.id) === 'some'}
                  onChange={(next) => {
                    setChosen(new Map(chosen).set(tag.id, next))
                  }}
                />
              ))}
            </fieldset>
          )}
          {tooMany && (
            <p role="alert" className="text-sm text-destructive">
              {t('tags.tooMany', { count: MAX_TAG_CHANGE })}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="link"
              className="mr-auto px-0"
              onClick={() => {
                close(() => {
                  void navigate({ to: '/settings/$category', params: { category: 'reading' }, hash: 'tags' })
                })
              }}
            >
              {t('tags.manage')}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                close()
              }}
            >
              {t('tags.cancel')}
            </Button>
            <Button
              type="button"
              disabled={count === 0 || tooMany}
              onClick={() => {
                close(() => {
                  onApply(change)
                })
              }}
            >
              {t('tags.apply')}
            </Button>
          </div>
        </div>
      )}
    </ResponsiveDialog>
  )
}
