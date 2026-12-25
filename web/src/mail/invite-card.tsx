import { useId, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, CalendarX2 } from 'lucide-react'

import type { Invite, InvitePerson, MessageView } from '@/api/mail.ts'
import { useTimeZone } from '@/lib/time-zone.ts'

import { addressFull, addressLabel } from './format.ts'
import { MAIL_NS } from './i18n.ts'
import { InviteAnswers } from './invite-answer.tsx'
import { inviteTime } from './invite-time.ts'
import { eventTime } from './their-time.ts'

/** The event a message invites to, cancels or answers, above its body. */
export function InviteCard({ view }: { view: MessageView }): ReactElement | null {
  const { t, i18n } = useTranslation(MAIL_NS)
  const timeZone = useTimeZone()
  const titleId = useId()
  const { invite } = view
  if (invite === null) {
    return null
  }
  const Icon = invite.cancelled ? CalendarX2 : CalendarDays
  const answer = invite.method === 'reply' ? invite.people[0] : undefined
  const { repeats } = invite
  const theirs = eventTime(i18n.language, invite, timeZone)
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <div className="flex items-start gap-2">
        <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col">
          <p className={invite.cancelled ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{t(headingKey(invite))}</p>
          <h3 id={titleId} className="text-base font-medium break-words">
            {invite.summary === '' ? t('invite.untitled') : invite.summary}
          </h3>
        </div>
      </div>
      {answer !== undefined && (
        <p>{t(`invite.personAnswered.${answer.answer ?? 'none'}`, { name: addressLabel(answer) })}</p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <Line label={t('invite.when')}>
          {inviteTime(i18n.language, invite, timeZone) ?? t('invite.noTime')}
          {theirs !== null && <span className="block text-muted-foreground">{t('invite.theirTime', { ...theirs })}</span>}
          {repeats !== null && (
            <span className="block text-muted-foreground">{t(`invite.repeats.${repeats.frequency}`, { count: repeats.every })}</span>
          )}
          {invite.one_of_series && <span className="block text-muted-foreground">{t('invite.oneOfSeries')}</span>}
        </Line>
        {invite.location !== '' && <Line label={t('invite.where')}>{invite.location}</Line>}
        {invite.organizer !== null && <Line label={t('invite.organizer')}>{addressFull(invite.organizer)}</Line>}
      </dl>
      {invite.answers_as !== null && <InviteAnswers key={view.ref} view={view} answersAs={invite.answers_as} />}
      {answer === undefined && invite.people.length > 0 && <People invite={invite} />}
    </section>
  )
}

function headingKey(invite: Invite): string {
  if (invite.cancelled) {
    return 'invite.cancelled'
  }
  return invite.method === 'reply' ? 'invite.reply' : invite.method === 'request' ? 'invite.request' : 'invite.event'
}

function Line({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function People({ invite }: { invite: Invite }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const more = invite.people_count - invite.people.length
  return (
    <details>
      <summary className="cursor-pointer text-muted-foreground">{t('invite.people', { count: invite.people_count })}</summary>
      <ul className="mt-1 flex flex-col gap-0.5">
        {invite.people.map((person: InvitePerson, index) => (
          // The sender may list an address twice.
          <li key={index} className="flex flex-wrap gap-x-2 break-words">
            <span className="min-w-0 break-all">{addressFull(person)}</span>
            {person.answer !== null && <span className="text-muted-foreground">{t(`invite.answers.${person.answer}`)}</span>}
          </li>
        ))}
        {more > 0 && <li className="text-muted-foreground">{t('invite.morePeople', { count: more })}</li>}
      </ul>
    </details>
  )
}
