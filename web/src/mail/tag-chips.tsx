import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'

import type { Tag } from '@/api/tags.ts'
import { cn } from '@/lib/utils.ts'

import { MAIL_NS } from './i18n.ts'

/** One tag: its name on its colour. */
export function TagChip({ tag, className }: { tag: Pick<Tag, 'name' | 'colour'>; className?: string }): ReactElement {
  return (
    <span data-tag-colour={tag.colour} className={cn('inline-flex max-w-40 items-center rounded-full px-2 text-xs leading-5', className)}>
      <span className="truncate">{tag.name}</span>
    </span>
  )
}

/**
 * The tags a message holds, as chips: on a row only shown, in the message view each with a `×`
 * that takes it off (`onUntag`).
 */
export function TagChips({
  tags,
  className,
  onUntag,
}: {
  tags: readonly Tag[]
  className?: string
  onUntag?: (tag: Tag) => void
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  if (tags.length === 0) {
    return null
  }
  return (
    <ul aria-label={t('tags.chips')} className={cn('flex min-w-0 flex-wrap items-center gap-1', className)}>
      {tags.map((tag) => (
        <li key={tag.id} data-tag-colour={tag.colour} className="inline-flex max-w-40 items-center rounded-full text-xs leading-5">
          <span className={cn('truncate', onUntag === undefined ? 'px-2' : 'pl-2')}>{tag.name}</span>
          {onUntag !== undefined && (
            <button
              type="button"
              className="-my-0.5 ml-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/15"
              aria-label={t('tags.untagOne', { name: tag.name })}
              onClick={() => {
                onUntag(tag)
              }}
            >
              <X aria-hidden className="size-3" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

/** A row's tags, after its subject: only shown, named for screen readers as the row's tags. */
export function RowTags({ tags, className }: { tags: readonly Tag[]; className?: string }): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  if (tags.length === 0) {
    return null
  }
  return (
    <span data-row-tags className={cn('flex min-w-0 shrink items-center gap-1 overflow-hidden', className)}>
      <span className="sr-only">{`${t('tags.chips')}: `}</span>
      {tags.map((tag) => (
        <TagChip key={tag.id} tag={tag} className="shrink-0 font-normal" />
      ))}
    </span>
  )
}
