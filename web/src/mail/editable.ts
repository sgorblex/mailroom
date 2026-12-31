import { BLOCK_STYLE, declarations, FONT, IMAGE_STYLE, keptDeclarations, LINE_STYLE, LINK_STYLE, LIST_STYLE, PLAIN_VALUE, TABLE_STYLE, TEXT_STYLE } from './kept-style.ts'

const TEXT_BLOCKS = ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']
const BLOCK = ['align', 'dir']
const CELL = ['align', 'valign', 'bgcolor', 'width', 'height', 'nowrap', 'scope', 'colspan', 'rowspan']

/** What the rich editor holds as it is, with the attributes it keeps of each; it would drop the rest. */
const HELD = new Map<string, string[]>([
  ...TEXT_BLOCKS.map((tag): [string, string[]] => [tag, BLOCK]),
  ...['BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'STRIKE', 'SPAN', 'TBODY', 'THEAD', 'TFOOT', 'COLGROUP', 'CAPTION'].map(
    (tag): [string, string[]] => [tag, []],
  ),
  ['HR', ['width', 'align']],
  ['FONT', ['color', 'face', 'size']],
  ['UL', BLOCK],
  ['OL', ['start', 'type', ...BLOCK]],
  ['LI', BLOCK],
  ['BLOCKQUOTE', ['type', ...BLOCK]],
  ['A', ['href', 'target', 'rel', 'title']],
  ['TABLE', ['align', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'width', 'height', 'dir']],
  ['TR', ['align', 'valign', 'bgcolor', 'height']],
  ['TD', CELL],
  ['TH', CELL],
  ['COL', ['span', 'width']],
])

/** The styles it keeps of each on the element itself. */
const HELD_STYLE = new Map<string, RegExp>([
  ...[...TEXT_BLOCKS, 'BLOCKQUOTE'].map((tag): [string, RegExp] => [tag, BLOCK_STYLE]),
  ...['UL', 'OL', 'LI'].map((tag): [string, RegExp] => [tag, LIST_STYLE]),
  ...['TABLE', 'TR', 'TD', 'TH', 'COL'].map((tag): [string, RegExp] => [tag, TABLE_STYLE]),
  ...['SPAN', 'FONT', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL', 'STRIKE'].map((tag): [string, RegExp] => [tag, /^background-color$/]),
  ['A', LINK_STYLE],
  ['IMG', IMAGE_STYLE],
  ['HR', LINE_STYLE],
])

/** As *Settings* writes one: an image embedded in it. */
const EMBEDDED_IMAGE = ['src', 'alt', 'title', 'width', 'height']

/** Whether the text's own marks say what `declaration` does, or it changes nothing. */
function isText(element: Element, declaration: string): boolean {
  const [name = '', value = ''] = declaration.split(':', 2).map((part) => part.trim().toLowerCase())
  if (TEXT_STYLE.test(name)) {
    return (name === 'font-family' ? FONT : PLAIN_VALUE).test(value)
  }
  switch (name) {
    case 'font-weight':
      return /^(?:bold|[5-9]00)$/.test(value) || (/^(?:normal|400)$/.test(value) && element.closest('b, strong, th, h1, h2, h3, h4, h5, h6') === null)
    case 'font-style':
      return value === 'italic' || (value === 'normal' && element.closest('i, em') === null)
    case 'text-decoration':
      return /^(?:underline|line-through|none)$/.test(value)
    default:
      return false
  }
}

function holds(element: Element, images: boolean): boolean {
  const tag = element.tagName
  const attributes = images && tag === 'IMG' ? EMBEDDED_IMAGE : HELD.get(tag)
  if (attributes === undefined || !element.getAttributeNames().every((name) => name === 'style' || name === 'lang' || attributes.includes(name))) {
    return false
  }
  // The rows go in one body, where a foot's stay last only if they are; a caption keeps its text.
  if ((tag === 'TFOOT' && element.nextElementSibling !== null) || (tag === 'CAPTION' && element.children.length > 0)) {
    return false
  }
  const style = HELD_STYLE.get(tag)
  return declarations(element.getAttribute('style')).every(
    (declaration) => (style !== undefined && keptDeclarations(declaration, style).length > 0) || isText(element, declaration),
  )
}

/**
 * Whether the rich editor can hold `html` without losing any of it; with `images`, as in
 * *Settings*, embedded ones too. A signature it cannot is kept and shown as it is, never opened for
 * editing.
 */
export function isEditable(html: string, images = false): boolean {
  const { body } = new window.DOMParser().parseFromString(html, 'text/html')
  return Array.from(body.querySelectorAll('*')).every((element) => holds(element, images))
}
