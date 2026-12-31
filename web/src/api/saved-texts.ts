import { z } from 'zod'

import { apiDelete, apiGetJson, apiPostJson, apiPutJson } from './http.ts'

const savedTextsPath = '/api/v1/mail/saved-texts'

/** As the server keeps them: `MAX_SAVED_TEXTS`, `MAX_NAME`. */
export const MAX_SAVED_TEXTS = 100
export const MAX_SAVED_TEXT_NAME = 60

const savedTextSchema = z.object({
  id: z.number(),
  name: z.string(),
  html: z.string(),
  /** `html` as a message's text part has it. */
  text: z.string(),
})
export type SavedText = z.infer<typeof savedTextSchema>
export type SavedTextChange = Pick<SavedText, 'name' | 'html'>

/** The user's saved texts, by name. */
export function listSavedTexts(signal?: AbortSignal): Promise<SavedText[]> {
  return apiGetJson(savedTextsPath, { init: { signal }, schema: z.array(savedTextSchema) })
}

export function addSavedText(change: SavedTextChange): Promise<SavedText> {
  return apiPostJson(savedTextsPath, change, { schema: savedTextSchema })
}

export function changeSavedText(id: number, change: SavedTextChange): Promise<SavedText> {
  return apiPutJson(`${savedTextsPath}/${String(id)}`, change, { schema: savedTextSchema })
}

export async function removeSavedText(id: number): Promise<void> {
  await apiDelete(`${savedTextsPath}/${String(id)}`)
}
