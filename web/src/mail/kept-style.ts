const BOX = '(?:(?:margin|padding)(?:-(?:top|right|bottom|left))?|border(?:-(?:collapse|spacing|radius|width|style|color|top|right|bottom|left))?|background-color)'
const TEXT = '(?:text-align|line-height|text-indent|font-size)'
/** The styles of a table kept: its lines, spacing, sizes, alignment and backgrounds. */
export const TABLE_STYLE = new RegExp(`^(?:${BOX}|${TEXT}|vertical-align|white-space|table-layout|(?:min-|max-)?(?:width|height))$`)
/** The space a block keeps around it. */
export const SPACING = /^margin(?:-(?:top|right|bottom|left))?$/
/** What a paragraph, a heading, a list or a quote keeps of its look. */
export const BLOCK_STYLE = new RegExp(`^(?:${BOX}|${TEXT})$`)
/** Of preformatted text: whether its long lines wrap, too. */
export const PRE_STYLE = new RegExp(`^(?:${BOX}|${TEXT}|white-space)$`)
/** Of a list and its items: their marks too, which have the item's colour. */
export const LIST_STYLE = new RegExp(`^(?:${BOX}|${TEXT}|list-style-type|color)$`)
/** Of a link: what makes one a button, or takes its line away. */
export const LINK_STYLE = new RegExp(`^(?:${BOX}|text-decoration|display)$`)
/** Of an image: its size, its lines and its place. */
export const IMAGE_STYLE = new RegExp(`^(?:${BOX}|vertical-align|display|(?:min-|max-)?(?:width|height))$`)
/** Of a line across the message. */
export const LINE_STYLE = new RegExp(`^(?:${BOX}|color|(?:max-)?width|height)$`)
/** What text takes from what it is in, kept on the text itself (`look-marks.ts`). */
export const TEXT_STYLE = /^(?:color|font-size|font-family)$/

/** Nothing a value could reach out or hide anything with: no quote, colon, slash or escape. */
export const PLAIN_VALUE = /^[\w\s#%.,()+-]*$/
/** Names of fonts, which may be quoted. */
export const FONT = /^[\w\s,'"-]+$/
/** Space below zero could draw a message's text over the page around it. */
const NEGATIVE = /(?:^|\s)-|\(/
/** A size of its own, which a block has beside its text: one relative to what is around would count twice. */
const OWN_SIZE = /^[\d.]+(?:px|pt)$/

const ZERO = /(?<![\w.])0(?:\.0+)?(?:px|pt|pc|em|rem|ex|ch|cm|mm|in|%)(?!\w)/gi

/** One zero for all the ways to write it, so that the same space is the same string. Not for a colour, whose zeros have units of their own. */
function plainZero(value: string): string {
  const zeros = value.replace(ZERO, '0')
  return /^0(?:\s+0)*$/.test(zeros) ? '0' : zeros
}

export function declarations(style: string | null): string[] {
  return (style ?? '')
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== '')
}

export function keptDeclarations(style: string | null, allowed: RegExp): string[] {
  return declarations(style).flatMap((declaration) => {
    const colon = declaration.indexOf(':')
    const name = declaration.slice(0, colon).trim().toLowerCase()
    const said = declaration.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim()
    const value = /^(?:margin|padding)/.test(name) ? plainZero(said) : said
    const kept = colon > 0 && allowed.test(name) && isPlain(name, value)
    return kept ? [`${name}: ${value}`] : []
  })
}

function isPlain(name: string, value: string): boolean {
  if (value === '' || !PLAIN_VALUE.test(value) || /var\(/i.test(value)) {
    return false
  }
  return name === 'font-size' ? OWN_SIZE.test(value) : !(/^margin|^text-indent/.test(name) && NEGATIVE.test(value))
}

/** The declarations of `element`'s style that `allowed` names, as a `style`; `null` for none. */
export function keptStyle(element: Element, allowed: RegExp): string | null {
  const kept = keptDeclarations(element.getAttribute('style'), allowed)
  return kept.length > 0 ? kept.join('; ') : null
}
