import { render, screen, within, type BoundFunctions, type queries } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import type { Editor } from '@tiptap/react'
import type { ComponentProps } from 'react'

import { RichEditor } from '@/mail/rich-editor.tsx'

export interface EditorPage {
  user: UserEvent
  /** The editor's instance, to select what a pointer would. */
  editor: Editor
  /** The HTML of its last change, what a save would send; `null` before any. */
  saved: () => string | null
  toolbar: BoundFunctions<typeof queries>
  /** Picks an item of one of the toolbar's menus. */
  pick: (menu: string, item: string) => Promise<void>
}

/** The rich editor on its own, open on `html`. */
export async function renderEditor(html: string, props: Partial<ComponentProps<typeof RichEditor>> = {}): Promise<EditorPage> {
  const user = userEvent.setup()
  let saved: string | null = null
  render(
    <>
      <span id="label">Message</span>
      <RichEditor
        focusStart={false}
        labelId="label"
        html={html}
        inline={[]}
        locked={false}
        onChange={(changed) => {
          saved = changed
        }}
        onImages={() => null}
        onFiles={() => undefined}
        {...props}
      />
    </>,
  )
  const body = await screen.findByRole<HTMLElement & { editor: Editor }>('textbox', { name: 'Message' })
  const toolbar = within(screen.getByRole('toolbar', { name: 'Formatting' }))
  return {
    user,
    editor: body.editor,
    saved: () => saved,
    toolbar,
    pick: async (menu, item) => {
      await user.click(toolbar.getByRole('button', { name: menu }))
      const open = within(await screen.findByRole('menu'))
      await user.click(open.getByText(item, { exact: true }))
    },
  }
}
