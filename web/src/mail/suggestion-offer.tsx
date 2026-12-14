import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { offeredSuggestion } from '@/api/suggestions.ts'
import { suggestionsQuery } from '@/filters/queries.ts'
import { suggestionQuestion } from '@/filters/suggestion-words.ts'

import { useFiltersOffered } from './filter-draft.ts'
import { MAIL_NS } from './i18n.ts'
import { useLiveEvents } from './live-context.ts'
import { useToast } from './toast-context.ts'

/** The offer's strings, in the mail screen's own namespace. */
const WORDS = 'suggestionOffer'
/** The Filters page's *Suggestions* section, as the palette opens it. */
const SUGGESTIONS_HASH = 'filter-suggestions'

/**
 * Offers each new filter suggestion once, as the worker makes it while the mail screen is open: a
 * toast beside the others (an Undo stays), *Always move mail from … to …?* with *Create filter*
 * (or *Review* for one about a filter). Left alone, it stays on the Filters page.
 */
export function SuggestionOffer(): null {
  const { t, i18n } = useTranslation(MAIL_NS)
  const { pin } = useToast()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const filters = useFiltersOffered()
  const seen = useRef(new Set<number>())

  useLiveEvents((event) => {
    if (event.type !== 'suggestion' || !filters || seen.current.has(event.id)) {
      return
    }
    seen.current.add(event.id)
    void (async () => {
      const suggestions = await queryClient.query({ ...suggestionsQuery, staleTime: 0 })
      const suggestion = suggestions.find((each) => each.id === event.id)
      // Claimed first: of the user's tabs, only the one the server hands it to offers it.
      if (suggestion === undefined || suggestion.offered || !(await offeredSuggestion(suggestion.id))) {
        return
      }
      const key = `suggestion:${String(suggestion.id)}`
      const question = suggestionQuestion(t, i18n.language, suggestion, WORDS)
      const close = (): void => {
        pin(key, null)
      }
      pin(key, {
        message: question,
        spoken: question,
        action: {
          label: suggestion.kind === 'new' ? t('suggestionOffer.create') : t('suggestionOffer.review'),
          run: () => {
            close()
            void (suggestion.kind === 'new'
              ? navigate({ to: '/filters/new', search: { suggestion: suggestion.id } })
              : navigate({ to: '/filters', hash: SUGGESTIONS_HASH }))
          },
        },
        onDismiss: close,
      })
    })().catch(() => undefined)
  })
  return null
}
