import { useQuery } from '@tanstack/react-query'

import type { Tag } from '@/api/tags.ts'
import { tagsQuery } from '@/mail/queries.ts'

const NO_TAGS: readonly Tag[] = []

/** The user's tags, which filters name by keyword; none where the instance keeps no mail (no tags to read). */
export function useTags(): readonly Tag[] {
  return useQuery({ ...tagsQuery(), retry: false }).data ?? NO_TAGS
}

/** The user's tag kept as `keyword` (servers compare keywords ignoring case), if any. */
export function tagOfKeyword(tags: readonly Tag[], keyword: string): Tag | undefined {
  const lowered = keyword.toLowerCase()
  return tags.find((tag) => tag.keyword.toLowerCase() === lowered)
}

/** A tag's name by its keyword, for the filters' wording. */
export function useTagName(): (keyword: string) => string | undefined {
  const tags = useTags()
  return (keyword) => tagOfKeyword(tags, keyword)?.name
}
