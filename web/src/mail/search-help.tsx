import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'

import type { Account } from '@/api/accounts.ts'
import { Button } from '@/components/ui/button.tsx'
import { ResponsiveDialog } from '@/components/ui/responsive-dialog.tsx'

import { MAIL_NS } from './i18n.ts'
import { accountTerm, MAX_DEPTH, MAX_NODES, termFor } from './search-syntax.ts'

/**
 * The guide to the search syntax beside the box: each key and operator with an example, which a
 * click adds to the line (`onInsert`, once the guide is closed), where a search is read, and what
 * is refused. `docs/requirements/mail-client.md`, *Search syntax*, says the same at length.
 */
export function SearchHelpDialog({
  accounts,
  onCancel,
  onInsert,
}: {
  accounts: Account[]
  onCancel: () => void
  onInsert: (example: string) => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const [first] = accounts
  const terms: [string, string][] = [
    ['from:ada', 'from'],
    ['to:bob', 'to'],
    ['subject:invoice', 'subject'],
    ['is:unread', 'is'],
    ['has:attachment', 'has'],
    ['after:2026-01-31', 'after'],
    ['before:2026-03-01', 'before'],
    ['in:INBOX', 'in'],
    [(first === undefined ? null : termFor('account', accountTerm(accounts, String(first.id)))) ?? 'account:*', 'account'],
    ['"board meeting"', 'words'],
  ]
  const operators: [string, string][] = [
    ['ada invoice', 'and'],
    ['from:ada OR from:bob', 'or'],
    ['-is:read', 'not'],
    ['(from:ada OR from:bob) has:attachment', 'group'],
  ]
  const title = t('search.help.title')
  return (
    <ResponsiveDialog label={title} size="lg" onCancel={onCancel}>
      {(close) => {
        const table = (heading: string, rows: [string, string][]): ReactElement => (
          <section className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">{heading}</h3>
            <ul className="flex flex-col">
              {rows.map(([example, name]) => (
                <li key={name} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-auto min-h-8 font-mono"
                    aria-label={t('search.help.insert', { example })}
                    onClick={() => {
                      close(() => {
                        onInsert(example)
                      })
                    }}
                  >
                    {example}
                  </Button>
                  <span className="min-w-0 flex-1 text-sm text-muted-foreground">{t(`search.help.explain.${name}`)}</span>
                </li>
              ))}
            </ul>
          </section>
        )
        return (
          <div className="flex max-h-[80dvh] flex-col gap-3 overflow-y-auto">
            <h2 className="text-base font-medium">{title}</h2>
            <p className="text-sm text-muted-foreground">{t('search.help.intro')}</p>
            {table(t('search.help.terms'), terms)}
            {table(t('search.help.operators'), operators)}
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">{t('search.help.whereTitle')}</h3>
              <p className="text-sm text-muted-foreground">{t('search.help.where')}</p>
            </section>
            <section className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">{t('search.help.limitsTitle')}</h3>
              <ul className="list-disc pl-5 text-sm text-muted-foreground">
                <li>{t('search.help.limits.scope')}</li>
                <li>{t('search.help.limits.size', { nodes: MAX_NODES, depth: MAX_DEPTH })}</li>
                <li>{t('search.help.limits.values')}</li>
                <li>{t('search.help.limits.attachment')}</li>
              </ul>
            </section>
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  close()
                }}
              >
                {t('search.help.close')}
              </Button>
            </div>
          </div>
        )
      }}
    </ResponsiveDialog>
  )
}
