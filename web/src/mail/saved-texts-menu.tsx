import { useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, TextQuote } from 'lucide-react'

import type { SavedText } from '@/api/saved-texts.ts'
import { Button } from '@/components/ui/button.tsx'
import { Menu } from '@/components/ui/menu.tsx'

import { MAIL_NS } from './i18n.ts'

/** The composer's saved texts, by name: the one chosen goes in the body. */
export function SavedTextsMenu({
  savedTexts,
  disabled,
  onInsert,
}: {
  savedTexts: SavedText[]
  disabled: boolean
  onInsert: (savedText: SavedText) => void
}): ReactElement | null {
  const { t } = useTranslation(MAIL_NS)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  if (savedTexts.length === 0) {
    return null
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(event) => {
          setAnchor(anchor === null ? event.currentTarget : null)
        }}
      >
        {t('compose.savedTexts')}
        <ChevronDown aria-hidden="true" />
      </Button>
      {anchor !== null && !disabled && (
        <Menu
          label={t('compose.savedTexts')}
          anchor={anchor}
          items={savedTexts.map((each) => ({
            id: String(each.id),
            label: each.name,
            icon: <TextQuote aria-hidden="true" />,
            onSelect: () => {
              onInsert(each)
            },
          }))}
          onClose={() => {
            setAnchor(null)
          }}
        />
      )}
    </>
  )
}
