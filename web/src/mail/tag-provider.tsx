import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { tagMessages, type Tag } from '@/api/tags.ts'
import { queuedCount } from '@/lib/connection.ts'

import { MAIL_NS } from './i18n.ts'
import { mailCodeMessage, mailErrorMessage } from './messages.ts'
import { ALL_MESSAGES_KEY, ALL_READS_KEY, tagsQuery } from './queries.ts'
import { TagContext, type Tagged, type Tagging } from './tag-context.ts'
import { TagDialog } from './tag-dialog.tsx'
import { batches, ordered, undoChanges, type Change } from './tags.ts'
import { useToast } from './toast-context.ts'

const NO_TAGS: readonly Tag[] = []
const NONE: readonly number[] = []

/** `changed` without the entries that still show what `ours` set: a later change's stay. */
function withoutOurs(
  changed: ReadonlyMap<string, readonly number[]>,
  ours: ReadonlyMap<string, readonly number[]>,
): ReadonlyMap<string, readonly number[]> {
  return new Map([...changed].filter(([ref, shown]) => ours.get(ref) !== shown))
}

/**
 * Tags messages on the mail screen: the picker, a chip's ×, what each row shows as soon as the
 * server answers, and a toast whose Undo sets back what changed. The lists and the open message
 * are read again after.
 */
export function TagProvider({ children }: { children: ReactNode }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const toast = useToast()
  const queryClient = useQueryClient()
  const tags = useQuery(tagsQuery()).data ?? NO_TAGS
  // Each message's tags as this screen changed them, until the lists are read again.
  const [changed, setChanged] = useState<ReadonlyMap<string, readonly number[]>>(new Map())
  const [asking, setAsking] = useState<readonly Tagged[] | null>(null)

  const tagsOf = useCallback(
    (message: Pick<Tagged, 'ref' | 'tags'>): readonly number[] => changed.get(message.ref) ?? message.tags ?? NONE,
    [changed],
  )

  /**
   * Sends `changes`, with what the rows show meanwhile (`shown`); resolves, once each message's
   * tags read back show, to why one failed, or `null`. Once the lists are read again, the rows
   * show what the server keeps, but for those a later change shows since.
   */
  const send = useCallback(
    async (changes: readonly Change[], shown: ReadonlyMap<string, readonly number[]> = new Map()): Promise<string | null> => {
      const requests = changes.flatMap((change) => batches(change.refs).map((refs) => ({ ...change, refs })))
      let failure: string | null = null
      const answers = await Promise.all(
        requests.map((request) =>
          tagMessages(request.refs, request).catch((error: unknown) => {
            failure ??= mailErrorMessage(t, error, t('tags.failed'))
            return []
          }),
        ),
      )
      const groups = answers.flat()
      const read = groups.flatMap((group) => group.flags.flatMap((each) => (each.tags == null ? [] : [[each.ref, each.tags] as const])))
      const ours = new Map([...shown, ...read])
      if (read.length > 0) {
        setChanged((previous) => new Map([...previous, ...read]))
      }
      const refused = groups.find((group) => !group.ok)?.error
      if (refused != null) {
        failure ??= mailCodeMessage(t, refused.code, undefined, refused.message)
      }
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ALL_MESSAGES_KEY }),
        queryClient.invalidateQueries({ queryKey: ALL_READS_KEY }),
      ]).then(() => {
        setChanged((previous) => withoutOurs(previous, ours))
      })
      return failure
    },
    [queryClient, t],
  )

  const apply = useCallback(
    (messages: readonly Tagged[], add: readonly number[], remove: readonly number[]) => {
      if (messages.length === 0 || (add.length === 0 && remove.length === 0)) {
        return
      }
      // A row of a conversation stands for every message of it; what each held is known of its
      // latest only, so Undo is offered only when each row stands for its own message alone.
      const refs = messages.flatMap((message) => message.conversation?.refs ?? [message.ref])
      const alone = messages.every((message) => {
        const own = message.conversation?.refs ?? [message.ref]
        return own.length === 1 && own[0] === message.ref
      })
      const before = new Map(messages.map((message) => [message.ref, tagsOf(message)]))
      // Shown at once; what the server reads back replaces it.
      const shown = new Map(
        messages.map((message) => {
          const held = new Set(tagsOf(message))
          add.forEach((id) => held.add(id))
          remove.forEach((id) => held.delete(id))
          return [message.ref, ordered(tags, held)] as const
        }),
      )
      setChanged((previous) => new Map([...previous, ...shown]))
      const queuedBefore = queuedCount()
      void send([{ refs, add: [...add], remove: [...remove] }], shown).then((failure) => {
        if (failure !== null) {
          // Rows no answer read back show again what they hold.
          setChanged((previous) => withoutOurs(previous, shown))
          toast.show({ message: failure, tone: 'error' })
          return
        }
        const name = (id: number | undefined): string => tags.find((tag) => tag.id === id)?.name ?? ''
        const done =
          add.length === 1 && remove.length === 0
            ? t('tags.tagged', { name: name(add[0]) })
            : remove.length === 1 && add.length === 0
              ? t('tags.untagged', { name: name(remove[0]) })
              : t('tags.changed')
        // Done offline: it says it goes once Mailroom can be reached; its Undo is queued as it is.
        const message = queuedCount() > queuedBefore ? `${done} ${t('offline.queued')}` : done
        if (!alone) {
          toast.show({ message })
          return
        }
        const undo = (): void => {
          void send(undoChanges(before, add, remove)).then((undoFailure) => {
            if (undoFailure !== null) {
              toast.show({ message: undoFailure, tone: 'error' })
            }
          })
        }
        toast.show({ message, action: { label: t('undo.undo'), run: undo } })
      })
    },
    [send, t, tags, tagsOf, toast],
  )

  const tagging = useMemo<Tagging>(
    () => ({
      tags,
      tagsOf,
      pick: (messages) => {
        if (messages.length > 0) {
          setAsking(messages)
        }
      },
      untag: (message, id) => {
        apply([message], [], [id])
      },
    }),
    [apply, tags, tagsOf],
  )

  return (
    <TagContext value={tagging}>
      {children}
      {asking !== null && (
        <TagDialog
          tags={tags}
          held={asking.map(tagsOf)}
          onApply={({ add, remove }) => {
            setAsking(null)
            apply(asking, add, remove)
          }}
          onCancel={() => {
            setAsking(null)
          }}
        />
      )}
    </TagContext>
  )
}
