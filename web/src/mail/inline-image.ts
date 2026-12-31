import { NodeSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'
import Image, { type ImageOptions } from '@tiptap/extension-image'

import { declarations, IMAGE_STYLE, keptStyle } from './kept-style.ts'

/** The widths offered, in pixels: a logo's, and one that leaves room for the text. A larger image added starts at one. */
export const SMALL_WIDTH = 240
export const MEDIUM_WIDTH = 480
/** Never wider than what it is read on, a phone too. */
export const NEW_IMAGE = 'max-width: 100%; height: auto'

export type ImageSize = 'small' | 'medium' | 'original'
const WIDTHS: Record<ImageSize, number | null> = { small: SMALL_WIDTH, medium: MEDIUM_WIDTH, original: null }

/** The width to give an image added from `file`, at most `limit`; `null` to leave it its own. */
export async function widthFor(file: File, limit: number): Promise<number | null> {
  try {
    const bitmap = await createImageBitmap(file)
    const { width } = bitmap
    bitmap.close()
    return width > limit ? limit : null
  } catch {
    return null
  }
}

/** The size of the image selected: `null` for one of its own, `undefined` when none is. */
export function selectedSize({ state: { selection } }: Editor): ImageSize | null | undefined {
  if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') {
    return undefined
  }
  const { width, height, look } = selection.node.attrs as { width: string | number | null; height: unknown; look: string | null }
  if (height !== null || /(?:^|; )(?:width|height): (?!auto)/.test(look ?? '')) {
    return null
  }
  return (Object.keys(WIDTHS) as ImageSize[]).find((size) => String(WIDTHS[size]) === String(width)) ?? null
}

/** The image selected at `size`, in its own proportions; one smaller than that stays as it is. */
export function resizeImage(editor: Editor, size: ImageSize): void {
  const { selection } = editor.state
  const width = WIDTHS[size]
  const shown = editor.view.nodeDOM(selection.from)
  const own = shown instanceof HTMLImageElement && shown.naturalWidth > 0 ? shown.naturalWidth : Infinity
  const look = declarations(editor.getAttributes('image')['look'] as string | null).filter((declaration) => !/^(?:min-|max-)?(?:width|height):/.test(declaration))
  changeImage(editor, { width: width !== null && width < own ? width : null, height: null, look: [...look, NEW_IMAGE].join('; ') })
}

/** The image selected with other `attributes`, still selected. */
export function changeImage({ state: { selection, tr }, view }: Editor, attributes: Record<string, unknown>): void {
  if (selection instanceof NodeSelection) {
    tr.setNodeMarkup(selection.from, null, { ...selection.node.attrs, ...attributes })
    view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, selection.from)))
  }
}

type InlineImageOptions = ImageOptions & { resolve: (contentId: string) => string | undefined; embedded: boolean }

/**
 * An image the message shows in place: only `cid:` ones parse, and with `embedded` `data:` ones, so
 * nothing pasted reaches out. Its HTML keeps the `cid:`; what the editor shows is the upload or the
 * part it names.
 */
export const InlineImage = Image.extend<InlineImageOptions>({
  addOptions() {
    return { ...(this.parent?.() as ImageOptions), resolve: () => undefined, embedded: false }
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      look: { default: null, parseHTML: (element: HTMLElement) => keptStyle(element, IMAGE_STYLE), renderHTML: ({ look }) => (look === null ? {} : { style: String(look) }) },
    }
  },
  parseHTML() {
    return [{ tag: this.options.embedded ? 'img[src^="data:image/"]' : 'img[src^="cid:"]' }]
  },
  addNodeView() {
    const { resolve } = this.options
    return ({ node }) => {
      const dom = document.createElement('img')
      const { src, alt, width, height, look } = node.attrs as { src: string; alt: string | null; width: string | number | null; height: string | number | null; look: string | null }
      const url = src.startsWith('cid:') ? resolve(src.slice('cid:'.length)) : src
      if (url !== undefined) {
        dom.src = url
      }
      dom.style.cssText = look ?? ''
      if (width !== null) {
        dom.setAttribute('width', String(width))
      } else if (height !== null) {
        // The page's own styles would undo the attribute.
        dom.style.height = `${String(Number.parseInt(String(height), 10))}px`
      }
      dom.alt = alt ?? ''
      return { dom }
    }
  },
})
