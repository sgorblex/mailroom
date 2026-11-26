import { useCallback, useEffect, useRef } from 'react'

import type { AccountId } from '@/api/accounts.ts'

import type { Viewing } from './live-context.ts'
import { isSameFolder } from './triage-context.ts'

const CHANNEL = 'mailroom-viewing'

/** How long the other tabs have to say they show the folder before this one notifies. */
export const ANSWER_MS = 150

/** This tab's questions are told apart by this and a count. */
const TAB = Math.random().toString(36).slice(2)

/** What a tab asks over the channel before it notifies: does a focused tab show this folder? */
interface Question {
  ask: string
  account: AccountId
  folder: string
}

/** The answer of the tab that does, while it is visible and focused; the others say nothing. */
interface Answer {
  answer: string
}

function isQuestion(data: unknown): data is Question {
  if (typeof data !== 'object' || data === null) {
    return false
  }
  const { ask, account, folder } = data as Record<string, unknown>
  return typeof ask === 'string' && typeof account === 'number' && typeof folder === 'string'
}

function isAnswer(data: unknown): data is Answer {
  return typeof data === 'object' && data !== null && typeof (data as Record<string, unknown>)['answer'] === 'string'
}

/** Whether this tab is the one the user looks at. */
function focusedHere(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

/**
 * Whether the user sees `account`'s `folder` in the focused Mailroom tab, this one or another.
 * Asked when it matters: this tab asks the others over `BroadcastChannel('mailroom-viewing')`,
 * and the one that shows the folder while visible and focused answers within `ANSWER_MS`. Nothing
 * is kept between questions, so a tab that closed, crashed or lost focus unseen never silences
 * another. Without BroadcastChannel only this tab counts.
 */
export function useFocusedViewing(viewing: Viewing | null): (account: AccountId, folder: string) => Promise<boolean> {
  const channel = useRef<BroadcastChannel | null>(null)
  const latest = useRef(viewing)
  const waiting = useRef(new Map<string, (shown: boolean) => void>())
  const asked = useRef(0)

  const account = viewing?.account
  const folder = viewing?.folder
  useEffect(() => {
    latest.current = account === undefined || folder === undefined ? null : { account, folder }
  }, [account, folder])

  const showsHere = useCallback((account: AccountId, folder: string): boolean => {
    const here = latest.current
    return focusedHere() && here !== null && here.account === account && isSameFolder(here.folder, folder)
  }, [])

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') {
      return
    }
    const opened = new BroadcastChannel(CHANNEL)
    channel.current = opened
    const pending = waiting.current
    opened.addEventListener('message', (message: MessageEvent<unknown>) => {
      const data = message.data
      if (isQuestion(data)) {
        if (showsHere(data.account, data.folder)) {
          opened.postMessage({ answer: data.ask } satisfies Answer)
        }
      } else if (isAnswer(data)) {
        pending.get(data.answer)?.(true)
      }
    })
    return () => {
      opened.close()
      channel.current = null
      for (const resolve of pending.values()) {
        resolve(false)
      }
    }
  }, [showsHere])

  return useCallback(
    (account: AccountId, folder: string): Promise<boolean> => {
      if (showsHere(account, folder)) {
        return Promise.resolve(true)
      }
      const opened = channel.current
      if (opened === null) {
        return Promise.resolve(false)
      }
      asked.current += 1
      const ask = `${TAB}:${String(asked.current)}`
      const pending = waiting.current
      return new Promise((resolve) => {
        const done = (shown: boolean): void => {
          clearTimeout(timer)
          pending.delete(ask)
          resolve(shown)
        }
        const timer = setTimeout(() => {
          done(false)
        }, ANSWER_MS)
        pending.set(ask, done)
        opened.postMessage({ ask, account, folder } satisfies Question)
      })
    },
    [showsHere],
  )
}
