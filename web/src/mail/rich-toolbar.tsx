import { useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { redoDepth, undoDepth } from '@tiptap/pm/history'
import { useEditorState, type Editor } from '@tiptap/react'
import {
  AArrowDown,
  AArrowUp,
  Ban,
  Baseline,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Bold,
  Captions,
  Ellipsis,
  Grid2x2X,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  ImageOff,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  Minus,
  PanelTop,
  Pilcrow,
  Redo2,
  RemoveFormatting,
  Scan,
  Strikethrough,
  Table as TableIcon,
  TableColumnsSplit,
  TableRowsSplit,
  TextAlignCenter,
  TextAlignEnd,
  TextAlignStart,
  TextQuote,
  Type,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react'

import { Button } from '@/components/ui/button.tsx'
import { Menu, type MenuItem } from '@/components/ui/menu.tsx'
import { MD_QUERY, useMediaQuery } from '@/lib/media-query.ts'

import { asHeading, HEADINGS } from './body-nodes.ts'
import { clearFormatting } from './clear-formatting.ts'
import { MAIL_NS } from './i18n.ts'
import { resizeImage, selectedSize, type ImageSize } from './inline-image.ts'
import { insertBlock } from './insert-block.ts'
import { HIGHLIGHTS, TEXT_COLOURS, TEXT_SIZES } from './palette.ts'
import * as tables from './table-edits.ts'
import { align, alignment, commonValue, textSize, withoutBlockLook, type Alignment, type TextSize } from './text-look.ts'

const IMAGE_SIZES: ImageSize[] = ['small', 'medium', 'original']

const SIZE_ICONS = { small: AArrowDown, large: AArrowUp }
const ALIGNMENT_ICONS = { left: TextAlignStart, center: TextAlignCenter, right: TextAlignEnd }
const HEADING_ICONS = { 1: Heading1, 2: Heading2, 3: Heading3 }

interface Tool {
  id: string
  label: string
  icon: ReactNode
  /** Whether the text at the cursor has it; not given for what is not on or off. */
  pressed?: boolean
  run: () => void
  /** Where it is, if not in the row: in the last menu, on a phone or always. */
  menu?: 'phone' | 'always'
  /** Nothing to do now. */
  idle?: boolean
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

/** `tool` in a list when it is `offered`. */
function only(offered: boolean, tool: Tool): Tool[] {
  return offered ? [tool] : []
}

/** A colour of the palette as the editor shows it: turned over in a dark theme. */
function Swatch({ colour, letter = false }: { colour: string; letter?: boolean }): ReactElement {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center dark:hue-rotate-180 dark:invert">
      {letter ? (
        <span className="text-sm font-bold" style={{ color: colour }}>
          A
        </span>
      ) : (
        <span className="size-4 rounded-sm" style={{ backgroundColor: colour }} />
      )}
    </span>
  )
}

/** What the text at the cursor is: the buttons that are on. */
function lookAt(editor: Editor): Record<'bold' | 'italic' | 'underline' | 'strike' | 'link' | 'bulletList' | 'orderedList' | 'blockquote', boolean> & {
  heading: number | null
  table: tables.TableHere | null
  image: ImageSize | null | undefined
  colour: string | null
  highlight: string | null
  size: TextSize | 'normal' | null
  alignment: string
  undo: boolean
  redo: boolean
  /** Whether the list's item at the cursor can go further in, or out. */
  sink: boolean
  lift: boolean
} {
  return {
    bold: editor.isActive('bold'),
    italic: editor.isActive('italic'),
    underline: editor.isActive('underline'),
    strike: editor.isActive('strike'),
    link: editor.isActive('link'),
    bulletList: editor.isActive('bulletList'),
    orderedList: editor.isActive('orderedList'),
    blockquote: editor.isActive('blockquote'),
    heading: editor.isActive('heading') ? Number(editor.getAttributes('heading')['level']) : null,
    table: tables.tableHere(editor.state),
    image: selectedSize(editor),
    colour: commonValue(editor, 'textColour', TEXT_COLOURS),
    highlight: commonValue(editor, 'highlight', HIGHLIGHTS),
    size: textSize(editor),
    alignment: alignment(editor),
    undo: undoDepth(editor.state) > 0,
    redo: redoDepth(editor.state) > 0,
    sink: editor.can().sinkListItem('listItem'),
    lift: editor.can().liftListItem('listItem'),
  }
}

/** The rich editor's buttons, over its text: those used most in the row, the others in its menus. */
export function RichToolbar({
  editor,
  bodyId,
  locked,
  onLink,
  onAddImage,
  onDescribeImage,
  onPlainText,
}: {
  editor: Editor
  bodyId: string
  locked: boolean
  onLink: () => void
  /** Picks images to add; none can be without. */
  onAddImage?: () => void
  /** Asks for the description of the image selected. */
  onDescribeImage: () => void
  /** The switch to plain text; none without. */
  onPlainText?: () => void
}): ReactElement {
  const { t } = useTranslation(MAIL_NS)
  const phone = !useMediaQuery(MD_QUERY, true)
  const active = useEditorState({ editor, selector: ({ editor: current }) => lookAt(current) })

  const run = (command: (chain: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => () => {
    command(editor.chain()).run()
    // At once, not a frame later as the chain's own `focus`: what is typed next is the message's.
    editor.view.focus()
  }

  const edit = (change: (editor: Editor) => void) => () => {
    change(editor)
    editor.view.focus()
  }

  const history: Tool[] = [
    { id: 'undo', label: t('compose.undoChange'), icon: <Undo2 aria-hidden="true" />, idle: !active.undo, run: run((chain) => chain.undo()) },
    { id: 'redo', label: t('compose.redoChange'), icon: <Redo2 aria-hidden="true" />, idle: !active.redo, run: run((chain) => chain.redo()), menu: 'phone' },
  ]
  const tools: Tool[] = [
    { id: 'bold', label: t('compose.bold'), icon: <Bold aria-hidden="true" />, pressed: active.bold, run: run((chain) => chain.toggleBold()) },
    { id: 'italic', label: t('compose.italic'), icon: <Italic aria-hidden="true" />, pressed: active.italic, run: run((chain) => chain.toggleItalic()) },
    {
      id: 'underline',
      label: t('compose.underline'),
      icon: <UnderlineIcon aria-hidden="true" />,
      pressed: active.underline,
      run: run((chain) => chain.toggleUnderline()),
      menu: 'phone',
    },
    {
      id: 'strike',
      label: t('compose.strike'),
      icon: <Strikethrough aria-hidden="true" />,
      pressed: active.strike,
      run: run((chain) => chain.toggleStrike()),
      menu: 'always',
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
      menu: 'phone',
    },
    {
      id: 'quote',
      label: t('compose.quote'),
      icon: <TextQuote aria-hidden="true" />,
      pressed: active.blockquote,
      run: run((chain) => chain.toggleBlockquote()),
      menu: 'always',
    },
    ...only(onAddImage !== undefined, {
      id: 'image',
      label: t('compose.addImage'),
      icon: <ImagePlus aria-hidden="true" />,
      run: () => {
        onAddImage?.()
      },
    }),
    ...only(active.table === null, {
      id: 'table',
      label: t('compose.insertTable'),
      icon: <TableIcon aria-hidden="true" />,
      run: edit(tables.insertTable),
      menu: 'phone',
    }),
    ...only(active.sink, {
      id: 'indent',
      label: t('compose.indent'),
      icon: <ListIndentIncrease aria-hidden="true" />,
      run: run((chain) => chain.sinkListItem('listItem')),
      menu: 'always',
    }),
    ...only(active.lift, {
      id: 'outdent',
      label: t('compose.outdent'),
      icon: <ListIndentDecrease aria-hidden="true" />,
      run: run((chain) => chain.liftListItem('listItem')),
      menu: 'always',
    }),
    {
      id: 'line',
      label: t('compose.horizontalLine'),
      icon: <Minus aria-hidden="true" />,
      run: edit((at) => {
        insertBlock(at, at.schema.node('horizontalRule'), 'below')
      }),
      menu: 'always',
    },
    { id: 'clear', label: t('compose.clearFormatting'), icon: <RemoveFormatting aria-hidden="true" />, run: edit(clearFormatting), menu: 'always' },
  ]
  const inRow = ({ menu }: Tool): boolean => menu === undefined || (menu === 'phone' && !phone)
  const styles: MenuItem[] = [
    {
      id: 'normal',
      label: t('compose.normalText'),
      icon: <Pilcrow aria-hidden="true" />,
      checked: active.heading === null && active.size === 'normal',
      onSelect: run((chain) => chain.command(asHeading(null)).unsetMark('textSize').command(withoutBlockLook(/^font-size$/))),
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
    ...(['small', 'large'] as const).map((size) => {
      const Icon = SIZE_ICONS[size]
      return {
        id: size,
        label: t(`compose.textSize.${size}`),
        icon: <Icon aria-hidden="true" />,
        checked: active.size === size,
        onSelect: run((chain) => (active.size === size ? chain.unsetMark('textSize') : chain.setMark('textSize', { value: TEXT_SIZES[size] }))),
      }
    }),
  ]
  const colours: MenuItem[] = [
    {
      id: 'none',
      label: t('compose.noColour'),
      icon: <Ban aria-hidden="true" />,
      onSelect: run((chain) => chain.unsetMark('textColour').unsetMark('highlight').command(withoutBlockLook(/^(?:background-)?color$/))),
    },
    ...Object.entries(TEXT_COLOURS).map(([name, value]) => ({
      id: `text-${name}`,
      label: t(`compose.textColour.${name}`),
      icon: <Swatch colour={value} letter />,
      checked: active.colour === value,
      onSelect: run((chain) => (active.colour === value ? chain.unsetMark('textColour') : chain.setMark('textColour', { value }))),
    })),
    ...Object.entries(HIGHLIGHTS).map(([name, value]) => ({
      id: `highlight-${name}`,
      label: t(`compose.highlight.${name}`),
      icon: <Swatch colour={value} />,
      checked: active.highlight === value,
      onSelect: run((chain) => (active.highlight === value ? chain.unsetMark('highlight') : chain.setMark('highlight', { value }))),
    })),
  ]
  const alignments: MenuItem[] = (['left', 'center', 'right'] satisfies Alignment[]).map((to) => {
    const Icon = ALIGNMENT_ICONS[to]
    return {
      id: `align-${to}`,
      label: t(`compose.align.${to}`),
      icon: <Icon aria-hidden="true" />,
      checked: active.alignment === to,
      onSelect: edit((at) => {
        align(at, to)
      }),
    }
  })
  const uneven = active.table?.uneven === true ? t('compose.tableUneven') : null
  const table: MenuItem[] = [
    {
      id: 'above',
      label: t('compose.rowAbove'),
      icon: <BetweenHorizontalEnd aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit((at) => {
        tables.addRow(at, 'above')
      }),
    },
    {
      id: 'below',
      label: t('compose.rowBelow'),
      icon: <BetweenHorizontalStart aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit((at) => {
        tables.addRow(at, 'below')
      }),
    },
    {
      id: 'left',
      label: t('compose.columnLeft'),
      icon: <BetweenVerticalEnd aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit((at) => {
        tables.addColumn(at, 'left')
      }),
    },
    {
      id: 'right',
      label: t('compose.columnRight'),
      icon: <BetweenVerticalStart aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit((at) => {
        tables.addColumn(at, 'right')
      }),
    },
    {
      id: 'header',
      label: t('compose.headerRow'),
      icon: <PanelTop aria-hidden="true" />,
      checked: active.table?.headerRow === true,
      disabledReason: uneven,
      onSelect: edit(tables.toggleHeaderRow),
    },
    {
      id: 'deleteRow',
      label: t('compose.deleteRow'),
      icon: <TableRowsSplit aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit(tables.deleteRow),
    },
    {
      id: 'deleteColumn',
      label: t('compose.deleteColumn'),
      icon: <TableColumnsSplit aria-hidden="true" />,
      disabledReason: uneven,
      onSelect: edit(tables.deleteColumn),
    },
    {
      id: 'deleteTable',
      label: t('compose.deleteTable'),
      icon: <Grid2x2X aria-hidden="true" />,
      destructive: true,
      onSelect: edit(tables.deleteTable),
    },
  ]
  const image: MenuItem[] = [
    ...IMAGE_SIZES.map((size) => ({
      id: size,
      label: t(`compose.imageSize.${size}`),
      icon: <Scan aria-hidden="true" />,
      checked: active.image === size,
      onSelect: edit((at) => {
        resizeImage(at, size)
      }),
    })),
    { id: 'describe', label: t('compose.imageDescription'), icon: <Captions aria-hidden="true" />, onSelect: onDescribeImage },
    { id: 'remove', label: t('compose.removeImage'), icon: <ImageOff aria-hidden="true" />, destructive: true, onSelect: run((chain) => chain.deleteSelection()) },
  ]
  const more: MenuItem[] = [
    ...(phone ? alignments : []),
    ...[...history, ...tools]
      .filter((tool) => !inRow(tool) && tool.idle !== true)
      .map(({ id, label, icon, pressed, run: onSelect }) => ({ id, label, icon, checked: pressed, onSelect })),
    ...(onPlainText !== undefined
      ? [{ id: 'plain', label: t('compose.toPlainText'), icon: <Type aria-hidden="true" />, onSelect: onPlainText }]
      : []),
  ]

  const button = ({ id, label, icon, pressed, idle = false, run: onClick }: Tool): ReactElement => (
    <ToolButton key={id} label={label} pressed={pressed} disabled={locked || idle} onClick={onClick}>
      {icon}
    </ToolButton>
  )

  return (
    <div role="toolbar" aria-label={t('compose.formatting')} aria-controls={bodyId} className="flex flex-wrap items-center gap-0.5 border-b p-1">
      {history.filter(inRow).map(button)}
      <ToolMenu label={t('compose.textStyle')} icon={<Heading aria-hidden="true" />} pressed={active.heading !== null || active.size !== 'normal'} disabled={locked} items={styles} />
      {tools.filter(inRow).map(button)}
      <ToolMenu
        label={t('compose.colour')}
        icon={<Baseline aria-hidden="true" />}
        pressed={active.colour !== null || active.highlight !== null}
        disabled={locked}
        items={colours}
      />
      {!phone && <ToolMenu label={t('compose.alignment')} icon={<TextAlignStart aria-hidden="true" />} pressed={active.alignment !== 'left'} disabled={locked} items={alignments} />}
      {active.image !== undefined && <ToolMenu label={t('compose.image')} icon={<ImageIcon aria-hidden="true" />} pressed disabled={locked} items={image} />}
      {active.table !== null && <ToolMenu label={t('compose.table')} icon={<TableIcon aria-hidden="true" />} pressed disabled={locked} items={table} />}
      {more.length > 0 && <ToolMenu label={t('compose.moreFormatting')} icon={<Ellipsis aria-hidden="true" />} disabled={locked} items={more} />}
    </div>
  )
}
