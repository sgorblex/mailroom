import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiRequestError } from '@/api/http.ts'
import { CONFIG_PATH, OFFLINE_META, writeConfig } from '@/offline/config.ts'
import { dropFakeCaches, fakeCaches, type FakeCacheStorage } from '@/test/fake-caches.ts'

import type { ComposeForm } from './compose-form.ts'
import { amendOutbox, newEntry, putOutbox, readOutbox, readOutboxEntry, removeOutbox, type OutboxEntry } from './outbox.ts'
import { sendEntry } from './outbox-sender.ts'

const api = vi.hoisted(() => ({ saveDraft: vi.fn(), findDraft: vi.fn() }))
const flow = vi.hoisted(() => ({ runSend: vi.fn() }))
vi.mock('@/api/mail.ts', async (original) => ({ ...(await original<typeof import('@/api/mail.ts')>()), ...api }))
vi.mock('./send-flow.ts', async (original) => ({ ...(await original<typeof import('./send-flow.ts')>()), ...flow }))

let storage: FakeCacheStorage

const FORM: ComposeForm = {
  account: 1,
  from: null,
  to: [{ name: 'Ada', address: 'ada@example.org' }],
  cc: [],
  bcc: [],
  subject: 'Hello',
  text: '',
  html: '<p>Hi <img src="cid:pic"></p>',
  inline: [{ kind: 'file', id: 'i1', contentId: 'pic', file: new File(['png'], 'pic.png', { type: 'image/png' }) }],
  tray: [
    { kind: 'file', id: 't1', file: new File(['report'], 'report.pdf', { type: 'application/pdf' }) },
    { kind: 'part', id: 't2', ref: 'old', part: '2', name: 'kept.txt', size: 4, type: 'text/plain' },
  ],
}

function entry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return { ...newEntry({ composeId: 'c1', account: 1, ref: null, answers: null, forwards: null, form: FORM }), ...overrides }
}

beforeEach(async () => {
  storage = fakeCaches()
  await writeConfig({ user: 'ada', folders: {}, since: 0, seenAt: 0, syncedAt: null })
})

afterEach(() => {
  dropFakeCaches()
  vi.clearAllMocks()
})

describe('the Outbox', () => {
  it('keeps a message with its files, and gives it back as it was', async () => {
    await putOutbox(entry())
    const [kept] = await readOutbox()
    expect(kept?.form.subject).toBe('Hello')
    expect(kept?.form.tray[1]).toEqual(FORM.tray[1])
    const file = kept?.form.tray[0]
    expect(file?.kind === 'file' ? [file.file.name, file.file.type, await file.file.text()] : null).toEqual(['report.pdf', 'application/pdf', 'report'])
    const inline = kept?.form.inline[0]
    expect(inline?.contentId).toBe('pic')
    expect(inline?.kind === 'file' ? await inline.file.text() : null).toBe('png')
  })

  it('lists its messages oldest first, beside the rest of what is kept, and takes one out', async () => {
    await putOutbox(entry({ composeId: 'late', at: 2 }))
    await putOutbox(entry({ composeId: 'early', at: 1 }))
    expect((await readOutbox()).map((each) => each.composeId)).toEqual(['early', 'late'])

    await removeOutbox('early')
    expect((await readOutbox()).map((each) => each.composeId)).toEqual(['late'])
    expect(await readOutboxEntry('early')).toBeNull()
  })

  it('keeps nothing once Offline mail is off, and amends only what it holds still', async () => {
    expect(await putOutbox(entry({ composeId: 'kept' }))).toBe(true)
    await amendOutbox(entry({ composeId: 'deleted', ref: 'r1' }))
    expect(await readOutboxEntry('deleted')).toBeNull()

    await (await storage.open(OFFLINE_META)).delete(CONFIG_PATH)
    expect(await putOutbox(entry({ composeId: 'late' }))).toBe(false)
    expect(await readOutboxEntry('late')).toBeNull()
  })

  it('reads nothing where the browser keeps nothing', async () => {
    dropFakeCaches()
    expect(await readOutbox()).toEqual([])
    expect(await readOutboxEntry('c1')).toBeNull()
  })
})

describe('sending a message of the Outbox', () => {
  const signal = new AbortController().signal

  it('saves it as its draft, sends that held for an Undo, and takes it out', async () => {
    api.saveDraft.mockResolvedValue({ ref: 'r1', parts: [], inline: [], replaced: false, autosave: false })
    const held = { scheduled_id: 's1' }
    flow.runSend.mockResolvedValue({ kind: 'held', held })
    await putOutbox(entry())

    expect(await sendEntry(entry(), true, signal)).toEqual({ kind: 'held', held })
    const [fields, files] = api.saveDraft.mock.calls[0] as [{ compose_id: string; content_ids: string[]; keep: unknown[] }, File[]]
    expect(fields.compose_id).toBe('c1')
    expect(fields.content_ids).toEqual(['pic'])
    expect(fields.keep).toEqual([{ ref: 'old', part: '2', name: undefined }])
    expect(files.map((file) => file.name)).toEqual(['pic.png', 'report.pdf'])
    expect(flow.runSend).toHaveBeenCalledWith('r1', false, signal, true)
    expect(await readOutbox()).toEqual([])
  })

  it('waits, unchanged, while Mailroom is not reached', async () => {
    api.saveDraft.mockRejectedValue(new TypeError('Failed to fetch'))
    await putOutbox(entry())

    expect(await sendEntry(entry(), true, signal)).toEqual({ kind: 'unreached' })
    expect((await readOutboxEntry('c1'))?.refused).toBeNull()
    expect(flow.runSend).not.toHaveBeenCalled()
  })

  it('keeps the draft it saved, so that the next try replaces it, when the send did not reach Mailroom', async () => {
    api.saveDraft.mockResolvedValue({ ref: 'r1', parts: [], inline: [], replaced: false, autosave: false })
    flow.runSend.mockResolvedValue({ kind: 'refused', error: new ApiRequestError(502, null, 'Bad gateway'), gone: false })
    await putOutbox(entry())

    expect(await sendEntry(entry(), true, signal)).toEqual({ kind: 'unreached' })
    expect(await readOutboxEntry('c1')).toMatchObject({ ref: 'r1', refused: null })
  })

  it('waits for the user, with the reason, when the server will not keep it', async () => {
    api.saveDraft.mockRejectedValue(new ApiRequestError(422, { detail: { code: 'too_many_recipients' } }, 'Too many'))
    await putOutbox(entry())

    expect(await sendEntry(entry(), true, signal)).toEqual({ kind: 'refused', code: 'too_many_recipients' })
    expect((await readOutboxEntry('c1'))?.refused).toBe('too_many_recipients')
  })

  it('saves over the version Drafts holds now when its own was saved again elsewhere', async () => {
    api.saveDraft
      .mockRejectedValueOnce(new ApiRequestError(409, { detail: { code: 'stale_reference' } }, 'Stale'))
      .mockResolvedValue({ ref: 'r3', parts: [], inline: [], replaced: true, autosave: false })
    api.findDraft.mockResolvedValue({ ref: 'r2' })
    flow.runSend.mockResolvedValue({ kind: 'sent', result: {} })
    await putOutbox(entry({ ref: 'r1' }))

    expect(await sendEntry(entry({ ref: 'r1' }), false, signal)).toEqual({ kind: 'sent', result: {} })
    expect((api.saveDraft.mock.calls[1]?.[0] as { ref: string | null } | undefined)?.ref).toBe('r2')
    expect(api.findDraft).toHaveBeenCalledWith(1, 'c1')
    expect(flow.runSend).toHaveBeenCalledWith('r3', false, signal, false)
  })

  it('is not saved anew once gone from Drafts, sent or deleted there', async () => {
    api.saveDraft.mockRejectedValue(new ApiRequestError(404, { detail: { code: 'not_found' } }, 'Gone'))
    api.findDraft.mockResolvedValue(null)
    await putOutbox(entry({ ref: 'r1' }))

    expect(await sendEntry(entry({ ref: 'r1' }), false, signal)).toEqual({ kind: 'refused', code: 'stale_reference' })
    expect(api.saveDraft).toHaveBeenCalledOnce()
    expect(flow.runSend).not.toHaveBeenCalled()
  })

  it('waits when signed out, and leaves it in Drafts as unconfirmed on an error of the server after a lost answer', async () => {
    api.saveDraft.mockResolvedValue({ ref: 'r1', parts: [], inline: [], replaced: false, autosave: false })
    flow.runSend.mockResolvedValueOnce({ kind: 'refused', error: new ApiRequestError(401, null, 'Signed out'), gone: false })
    await putOutbox(entry())
    expect(await sendEntry(entry(), false, signal)).toEqual({ kind: 'unreached' })
    expect(await readOutboxEntry('c1')).toMatchObject({ refused: null })

    flow.runSend.mockResolvedValueOnce({ kind: 'refused', error: new ApiRequestError(500, null, 'Internal'), gone: false })
    expect(await sendEntry(entry(), false, signal)).toEqual({ kind: 'unknown' })
    expect(await readOutbox()).toEqual([])
  })

  it('leaves it in Drafts when the send failed', async () => {
    api.saveDraft.mockResolvedValue({ ref: 'r1', parts: [], inline: [], replaced: false, autosave: false })
    flow.runSend.mockResolvedValue({ kind: 'failed', code: 'smtp_rejected' })
    await putOutbox(entry())

    expect(await sendEntry(entry(), false, signal)).toEqual({ kind: 'failed', code: 'smtp_rejected' })
    expect(flow.runSend).toHaveBeenCalledWith('r1', false, signal, false)
    expect(await readOutbox()).toEqual([])
  })
})
