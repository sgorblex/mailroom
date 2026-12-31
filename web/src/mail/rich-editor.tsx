import { useEffect, useId, useImperativeHandle, useRef, useState, type ReactElement, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { Extension, EditorContent, Node, useEditor, type Editor } from '@tiptap/react'
import { DOMParser as SchemaParser, type Node as DocNode } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import Placeholder from '@tiptap/extension-placeholder'

import { messagePartUrl } from '@/api/mail.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'

import { bodyNodes } from './body-nodes.ts'
import { isPart, type InlineItem } from './compose-form.ts'
import { MAIL_NS } from './i18n.ts'
import { KeptSignature, pastedHtml } from './kept-signature.ts'
import { changeImage, InlineImage, MEDIUM_WIDTH, NEW_IMAGE, SMALL_WIDTH, widthFor } from './inline-image.ts'
import { withoutPageLook, withOwnLooks } from './look-marks.ts'
import { RichToolbar } from './rich-toolbar.tsx'
import { linkTarget, SHOWN_IMAGES } from './rich-text.ts'
import { SIGNATURE_MARK } from './signature.ts'
import { savedHtml } from './saved-html.ts'
import { insertSavedText } from './saved-text.ts'
import { linesOf } from './spacing.ts'

export interface RichEditorHandle {
  focus: (where?: 'start') => void
  /**
   * The signature `before` (HTML; `null` for none) swapped for `after`, where the signature's
   * block still holds `before` as it was put there. A message without the block gets one at its
   * end only with `append`, and only if it had no signature to lose.
   */
  swapSignature: (before: string | null, after: string | null, append: boolean) => void
  /**
   * The signature the user picked (HTML; `null` for none), in place of whatever the signature's
   * block holds; with no block, at the end with `append`, else below what the cursor is in.
   */
  pickSignature: (after: string | null, append: boolean) => void
  /** Puts a saved text's HTML at the cursor. */
  insertSavedText: (html: string) => void
}

/**
 * The block the signature goes in, marked so the server keeps it; empty for none. One the editor
 * cannot hold is a `KeptSignature`.
 */
const SignatureBlock = Node.create({
  name: 'signature',
  group: 'block',
  content: 'block*',
  defining: true,
  parseHTML: () => [{ tag: `div[${SIGNATURE_MARK}]` }],
  renderHTML: () => ['div', { [SIGNATURE_MARK]: '' }, 0],
})

function isSignature(node: DocNode): boolean {
  return node.type.name === 'signature' || node.type.name === 'keptSignature'
}

/** The signature's HTML as a block of the editor's: parsed in an inert document, so nothing in it loads. */
function signatureNode(editor: Editor, html: string | null): DocNode | null {
  const parsed = new window.DOMParser().parseFromString(withOwnLooks(`<div ${SIGNATURE_MARK}="">${html ?? ''}</div>`), 'text/html')
  const node = SchemaParser.fromSchema(editor.schema).parse(parsed.body).firstChild
  return node !== null && isSignature(node) ? node : null
}

function swapSignature(editor: Editor, before: string | null, after: string | null, append: boolean): void {
  const block = signatureIn(editor)
  if (block === null) {
    if (append && before === null && after !== null) {
      insertSignature(editor, after, editor.state.doc.content.size)
    }
    return
  }
  const previous = signatureNode(editor, before)
  // A kept one cannot have been edited: the caller found it to be `before`, whose images a draft holds as parts.
  const untouched =
    block.node.type.name === 'keptSignature'
      ? before !== null
      : previous?.type === block.node.type && block.node.content.eq(previous.content)
  if (untouched) {
    replaceSignature(editor, block, after)
  }
}

function pickSignature(editor: Editor, after: string | null, append: boolean): void {
  const block = signatureIn(editor)
  if (block !== null) {
    replaceSignature(editor, block, after)
  } else if (after !== null) {
    const { doc, selection } = editor.state
    insertSignature(editor, after, append || selection.$to.depth === 0 ? doc.content.size : selection.$to.after(1))
  }
}

interface Block { node: DocNode; at: number }

function signatureIn(editor: Editor): Block | null {
  const { doc } = editor.state
  for (let index = 0, at = 0; index < doc.childCount; index += 1) {
    const node = doc.child(index)
    if (isSignature(node)) {
      return { node, at }
    }
    at += node.nodeSize
  }
  return null
}

function replaceSignature(editor: Editor, { node, at }: Block, after: string | null): void {
  const next = signatureNode(editor, after)
  if (next !== null) {
    editor.view.dispatch(editor.state.tr.replaceWith(at, at + node.nodeSize, next))
  }
}

function insertSignature(editor: Editor, after: string, at: number): void {
  const next = signatureNode(editor, after)
  if (next !== null) {
    editor.view.dispatch(editor.state.tr.insert(at, next))
  }
}

function dataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      }
    }
    reader.onerror = () => {
      reject(reader.error ?? new Error('unreadable'))
    }
    reader.readAsDataURL(file)
  })
}

/** A dialog of the editor's with one line to fill in; Enter applies it. */
function LineDialog({
  label,
  field,
  inputMode,
  value,
  problem,
  applyLabel,
  onChange,
  onApply,
  onClose,
}: {
  label: string
  field: string
  inputMode?: 'url'
  value: string
  problem: string | null
  applyLabel: string
  onChange: (value: string) => void
  onApply: () => void
  onClose: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const inputId = useId()
  const errorId = useId()
  return (
    <Dialog label={label} onCancel={onClose}>
      {/* Not a form: the dialog sits inside the composer's. */}
      <div className="flex flex-col gap-2">
        <label htmlFor={inputId} className="text-sm">
          {field}
        </label>
        <Input
          id={inputId}
          type="text"
          inputMode={inputMode}
          value={value}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? undefined : errorId}
          onChange={(event) => {
            onChange(event.target.value)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              onApply()
            }
          }}
        />
        {problem !== null && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <div className="mt-2 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('compose.cancel')}
          </Button>
          <Button type="button" size="sm" onClick={onApply}>
            {applyLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const current = editor.getAttributes('link')['href'] as unknown
  const [value, setValue] = useState(typeof current === 'string' ? current : '')
  const [invalid, setInvalid] = useState(false)

  function apply(): void {
    if (value.trim() === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      onClose()
      return
    }
    const href = linkTarget(value)
    if (href === null) {
      setInvalid(true)
      return
    }
    const chain = editor.chain().focus().extendMarkRange('link')
    if (editor.state.selection.empty && !editor.isActive('link')) {
      chain.insertContent({ type: 'text', text: value.trim(), marks: [{ type: 'link', attrs: { href } }] }).run()
    } else {
      chain.setLink({ href }).run()
    }
    onClose()
  }

  return (
    <LineDialog
      label={t('compose.link')}
      field={t('compose.linkAddress')}
      inputMode="url"
      value={value}
      problem={invalid ? t('compose.linkInvalid') : null}
      applyLabel={value.trim() === '' ? t('compose.removeLink') : t('compose.apply')}
      onChange={(next) => {
        setValue(next)
        setInvalid(false)
      }}
      onApply={apply}
      onClose={onClose}
    />
  )
}

/** What the image selected shows, for whoever does not see it. */
function ImageDialog({ editor, onClose }: { editor: Editor; onClose: () => void }): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const current = editor.getAttributes('image')['alt'] as unknown
  const [value, setValue] = useState(typeof current === 'string' ? current : '')
  return (
    <LineDialog
      label={t('compose.imageDescription')}
      field={t('compose.imageDescriptionHint')}
      value={value}
      problem={null}
      applyLabel={t('compose.apply')}
      onChange={setValue}
      onApply={() => {
        changeImage(editor, { alt: value.trim() })
        // A frame later: the editor takes no focus while the dialog is open.
        editor.commands.focus()
        onClose()
      }}
      onClose={onClose}
    />
  )
}

/**
 * The body in rich text (TipTap): headings, bold, italic, underline, links, lists, quotes and
 * tables, and images picked, pasted or dropped in going in place as inline parts. Its HTML is the
 * editor's own; the server sanitises it again before anything is stored or sent.
 */
export function RichEditor({
  ref,
  focusStart,
  labelId,
  html,
  inline,
  locked,
  onChange,
  onImages,
  onFiles,
  onPlainText,
  placeholder,
  embedImages = false,
}: {
  ref?: Ref<RichEditorHandle>
  /** Focused at its start once created, as a reply is. */
  focusStart: boolean
  labelId: string
  /** The body it opens on; later changes to it are its own. */
  html: string
  /** The inline parts it opens with. */
  inline: InlineItem[]
  locked: boolean
  onChange: (html: string, text: string) => void
  /** Images added to the text: the Content-ID of each as an inline part, `null` when they cannot be. None are taken without. */
  onImages?: (files: File[]) => string[] | null
  /** Other files dropped in, for the attachments. */
  onFiles: (files: File[]) => void
  /** The switch to plain text; none without. */
  onPlainText?: () => void
  /** What the empty editor shows; the message body's by default. */
  placeholder?: string
  /** Images go in the HTML itself, as `data:` URLs: `onImages` only allows them. */
  embedImages?: boolean
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const bodyId = useId()
  const [linking, setLinking] = useState(false)
  const [describing, setDescribing] = useState(false)
  const imageInput = useRef<HTMLInputElement>(null)
  /** What each `cid:` shows: a part's download, or a file read as a `data:` URL (the CSP allows no `blob:`). */
  const [shown] = useState(() => new Map(inline.filter(isPart).map((item) => [item.contentId, messagePartUrl(item.ref, item.part)])))
  const latest = useRef({ onChange, onImages, onFiles })
  useEffect(() => {
    latest.current = { onChange, onImages, onFiles }
  })
  // A save moves the parts to the new version's ref, and the old one is deleted with its version.
  useEffect(() => {
    const parts = new Map(inline.filter(isPart).map((item) => [item.contentId, messagePartUrl(item.ref, item.part)]))
    for (const [contentId, url] of shown) {
      if (!url.startsWith('data:') && !parts.has(contentId)) {
        shown.delete(contentId)
      }
    }
    for (const [contentId, url] of parts) {
      if (!(shown.get(contentId)?.startsWith('data:') ?? false)) {
        shown.set(contentId, url)
      }
    }
  }, [inline, shown])

  const editor = useEditor({
    extensions: [
      ...bodyNodes,
      InlineImage.configure({ inline: true, resolve: (contentId) => shown.get(contentId), embedded: embedImages }),
      SignatureBlock,
      KeptSignature.configure({ resolve: (contentId) => shown.get(contentId) }),
      Placeholder.configure({ placeholder: placeholder ?? t('compose.bodyPlaceholder') }),
      Extension.create({
        name: 'linkShortcut',
        addKeyboardShortcuts: () => ({
          'Mod-k': () => {
            setLinking(true)
            return true
          },
        }),
      }),
    ],
    content: withOwnLooks(html),
    editable: !locked,
    autofocus: focusStart ? 'start' : false,
    editorProps: {
      attributes: {
        id: bodyId,
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-labelledby': labelId,
        class: 'rich-body min-h-40 flex-1 px-3 py-2 text-base outline-none md:text-sm',
      },
      transformPastedHTML: (pasted) => withOwnLooks(withoutPageLook(pastedHtml(pasted))),
      clipboardTextParser: linesOf,
      handlePaste: (_view, event) => {
        // A word processor puts a picture of the copied text next to it: the text is what was meant.
        if (event.clipboardData?.types.includes('text/html') === true) {
          return false
        }
        const files = [...(event.clipboardData?.files ?? [])]
        return files.length > 0 && take(files, null)
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = [...(event.dataTransfer?.files ?? [])]
        if (moved || files.length === 0) {
          return false
        }
        return take(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null)
      },
    },
    onUpdate: ({ editor: changed }) => {
      // The text only says whether anything was written: the server derives the text part from
      // the HTML. A signature alone is nothing written, so a message left with only it is discarded.
      const text = changed.getText({ blockSeparator: '\n', textSerializers: { signature: () => '', keptSignature: () => '' } })
      latest.current.onChange(savedHtml(changed), text.trim() === '' ? '' : text)
    },
  })

  /** Files picked, pasted or dropped at `at` (the selection when `null`; after an image selected, which stays): images in place, the rest attached. */
  function take(files: File[], at: number | null): boolean {
    const images = files.filter((file) => SHOWN_IMAGES.has(file.type))
    const others = files.filter((file) => !SHOWN_IMAGES.has(file.type))
    if (others.length > 0) {
      latest.current.onFiles(others)
    }
    const contentIds = images.length > 0 ? (latest.current.onImages?.(images) ?? null) : null
    if (contentIds !== null) {
      place(images, contentIds, at).catch(() => undefined)
    }
    return true
  }

  async function place(images: File[], contentIds: string[], at: number | null): Promise<void> {
    const placed = await Promise.all(
      images.map(async (file, index) => {
        if (embedImages) {
          return { type: 'image', attrs: { src: await dataUrl(file), alt: '', width: await widthFor(file, SMALL_WIDTH), look: NEW_IMAGE } }
        }
        const contentId = contentIds[index] ?? ''
        shown.set(contentId, await dataUrl(file))
        return { type: 'image', attrs: { src: `cid:${contentId}`, alt: file.name, width: await widthFor(file, MEDIUM_WIDTH), look: NEW_IMAGE } }
      }),
    )
    // The composer may have closed, or the text changed, while the files were read.
    if (editor.isDestroyed) {
      return
    }
    const chain = editor.chain().focus()
    const { doc, selection } = editor.state
    const where = at ?? (selection instanceof NodeSelection ? selection.to : null)
    void (where === null ? chain.insertContent(placed) : chain.insertContentAt(Math.min(where, doc.content.size), placed)).run()
  }

  useEffect(() => {
    const apply = (): void => {
      editor.setEditable(!locked, false)
      editor.view.dom.setAttribute('aria-readonly', String(locked))
    }
    // The view exists once the editor is mounted, which is not before this runs the first time.
    if (editor.isInitialized) {
      apply()
      return undefined
    }
    editor.on('create', apply)
    return () => {
      editor.off('create', apply)
    }
  }, [editor, locked])

  useImperativeHandle(ref, () => ({
    focus: (where) => {
      editor.commands.focus(where ?? null)
    },
    swapSignature: (before, after, append) => {
      swapSignature(editor, before, after, append)
    },
    pickSignature: (after, append) => {
      pickSignature(editor, after, append)
    },
    insertSavedText: (saved) => {
      insertSavedText(editor, saved)
      editor.view.focus()
    },
  }))

  return (
    <div className="flex flex-1 flex-col rounded-md border border-input shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring">
      <RichToolbar
        editor={editor}
        bodyId={bodyId}
        locked={locked}
        onLink={() => {
          setLinking(true)
        }}
        onAddImage={onImages === undefined ? undefined : () => imageInput.current?.click()}
        onDescribeImage={() => {
          setDescribing(true)
        }}
        onPlainText={onPlainText}
      />
      {onImages !== undefined && (
        <input
          ref={imageInput}
          type="file"
          multiple
          accept={[...SHOWN_IMAGES].join(',')}
          hidden
          aria-label={t('compose.addImage')}
          onChange={(event) => {
            take([...(event.target.files ?? [])], null)
            event.target.value = ''
          }}
        />
      )}
      <EditorContent editor={editor} className="flex flex-1 flex-col" />
      {linking && (
        <LinkDialog
          editor={editor}
          onClose={() => {
            setLinking(false)
          }}
        />
      )}
      {describing && (
        <ImageDialog
          editor={editor}
          onClose={() => {
            setDescribing(false)
          }}
        />
      )}
    </div>
  )
}
