import { useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useEditorState, type Editor } from '@tiptap/react'
import {
  Bold,
  Ellipsis,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Pilcrow,
  TextQuote,
  Type,
  Underline as UnderlineIcon,
} from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { MD_QUERY, useMediaQuery } from '@/lib/media-query.ts'

import { asHeading, HEADINGS } from './body-nodes.ts'
import { MAIL_NS } from './i18n.ts'

const HEADING_ICONS = { 1: Heading1, 2: Heading2, 3: Heading3 }

interface Tool {
  id: string
  label: string
  icon: ReactNode
  /** Whether the text at the cursor has it; not given for what is not on or off. */
  pressed?: boolean
  run: () => void
  /** Not in the row on a phone, but in its last menu. */
  phoneMenu?: boolean
}

export function ToolButton({
  label,
  pressed,
  disabled,
  expanded,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  disabled: boolean
  /** Of a menu's button: whether it is open. */
  expanded?: boolean
  onClick: (button: HTMLElement) => void
  children: ReactNode
}): ReactElement {
  return (
    <Button
      type="button"
      variant={pressed === true ? 'secondary' : 'ghost'}
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-pressed={expanded === undefined ? pressed : undefined}
      aria-haspopup={expanded === undefined ? undefined : 'menu'}
      aria-expanded={expanded}
      disabled={disabled}
      // The editor keeps its selection: a click here must not take focus from it.
      onMouseDown={(event) => {
        event.preventDefault()
      }}
      onClick={(event) => {
        onClick(event.currentTarget)
      }}
    >
      {children}
    </Button>
  )
}

/** A button of the toolbar that opens a menu of `items`. */
function ToolMenu({
  label,
  icon,
  pressed,
  disabled,
  items,
}: {
  label: string
  icon: ReactNode
  pressed?: boolean
  disabled: boolean
  items: MenuItem[]
}): ReactElement {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  return (
    <>
      <ToolButton
        label={label}
        pressed={pressed}
        disabled={disabled}
        expanded={anchor !== null}
        onClick={(button) => {
          setAnchor(anchor === null ? button : null)
        }}
      >
        {icon}
      </ToolButton>
      {anchor !== null && !disabled && (
        <Menu
          label={label}
          anchor={anchor}
          items={items}
          onClose={() => {
            setAnchor(null)
          }}
        />
      )}
    </>
  )
}

/** What the text at the cursor is: the buttons that are on. */
function lookAt(editor: Editor): Record<'bold' | 'italic' | 'underline' | 'link' | 'bulletList' | 'orderedList' | 'blockquote', boolean> & { heading: number | null } {
  return {
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    link: editor.isActive('link'),
    bulletList: editor.isActive('bulletList'),
    orderedList: editor.isActive('orderedList'),
    blockquote: editor.isActive('blockquote'),
    heading: editor.isActive('heading') ? Number(editor.getAttributes('heading')['level']) : null,
  }
}

/** The rich editor's buttons, over its text: those used most in the row, the others in its menus. */
export function RichToolbar({
  editor,
  bodyId,
  locked,
  onLink,
  onPlainText,
  children,
}: {
  editor: Editor
  bodyId: string
  locked: boolean
  onLink: () => void
  /** The switch to plain text; none without. */
  onPlainText?: () => void
  /** Buttons of the editor's own. */
  children?: ReactNode
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const phone = !useMediaQuery(MD_QUERY, true)
  const active = useEditorState({ editor, selector: ({ editor: current }) => lookAt(current) })

  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () => {
    command(editor.chain()).run()
    // At once, not a frame later as the chain's own `focus`: what is typed next is the message's.
    editor.view.focus()
  }

  const tools: Tool[] = [
    { id: 'bold', label: t('compose.bold'), icon: <Bold aria-hidden="true" />, pressed: active.bold, run: run((chain) => chain.toggleBold()) },
    { id: 'italic', label: t('compose.italic'), icon: <Italic aria-hidden="true" />, pressed: active.italic, run: run((chain) => chain.toggleItalic()) },
    {
      id: 'underline',
      label: t('compose.underline'),
      icon: <UnderlineIcon aria-hidden="true" />,
      pressed: active.underline,
      run: run((chain) => chain.toggleUnderline()),
    },
    { id: 'link', label: t('compose.link'), icon: <LinkIcon aria-hidden="true" />, pressed: active.link, run: onLink },
    {
      id: 'bulletList',
      label: t('compose.bulletList'),
      icon: <List aria-hidden="true" />,
      pressed: active.bulletList,
      run: run((chain) => chain.toggleBulletList()),
    },
    {
      id: 'orderedList',
      label: t('compose.orderedList'),
      icon: <ListOrdered aria-hidden="true" />,
      pressed: active.orderedList,
      run: run((chain) => chain.toggleOrderedList()),
      phoneMenu: true,
    },
    {
      id: 'quote',
      label: t('compose.quote'),
      icon: <TextQuote aria-hidden="true" />,
      pressed: active.blockquote,
      run: run((chain) => chain.toggleBlockquote()),
      phoneMenu: true,
    },
  ]
  const styles: MenuItem[] = [
    {
      id: 'normal',
      label: t('compose.normalText'),
      icon: <Pilcrow aria-hidden="true" />,
      checked: active.heading === null,
      onSelect: run((chain) => chain.command(asHeading(null))),
    },
    ...HEADINGS.map((level) => {
      const Icon = HEADING_ICONS[level]
      return {
        id: `heading${String(level)}`,
        label: t(`compose.heading${String(level)}`),
        icon: <Icon aria-hidden="true" />,
        checked: active.heading === level,
        onSelect: run((chain) => chain.command(asHeading(level))),
      }
    }),
  ]
  const more: MenuItem[] = [
    ...tools
      .filter((tool) => phone && tool.phoneMenu === true)
      .map(({ id, label, icon, pressed, run: onSelect }) => ({ id, label, icon, checked: pressed, onSelect })),
    ...(phone && onPlainText !== undefined
      ? [{ id: 'plain', label: t('compose.toPlainText'), icon: <Type aria-hidden="true" />, onSelect: onPlainText }]
      : []),
  ]

  return (
    <div role="toolbar" aria-label={t('compose.formatting')} aria-controls={bodyId} className="flex flex-wrap items-center gap-0.5 border-b p-1">
      <ToolMenu label={t('compose.textStyle')} icon={<Heading aria-hidden="true" />} pressed={active.heading !== null} disabled={locked} items={styles} />
      {tools
        .filter((tool) => !phone || tool.phoneMenu !== true)
        .map(({ id, label, icon, pressed, run: onClick }) => (
          <ToolButton key={id} label={label} pressed={pressed} disabled={locked} onClick={onClick}>
            {icon}
          </ToolButton>
        ))}
      {children}
      {more.length > 0 && <ToolMenu label={t('compose.moreFormatting')} icon={<Ellipsis aria-hidden="true" />} disabled={locked} items={more} />}
      {!phone && onPlainText !== undefined && (
        <Button type="button" variant="ghost" size="xs" className="ml-auto" disabled={locked} onClick={onPlainText}>
          <Type aria-hidden="true" />
          {t('compose.plainText')}
        </Button>
      )}
    </div>
  )
}
