/** The styles of a table kept: its lines, spacing, sizes and alignment. Colours go, as in the rest of the text. */
export const TABLE_STYLE =
  /^(?:border(?:-(?:collapse|spacing|radius|width|style|color|top|right|bottom|left))?|(?:padding|margin)(?:-(?:top|right|bottom|left))?|text-align|vertical-align|white-space|table-layout|(?:min-|max-)?(?:width|height))$/
/** The space a paragraph or a list keeps around it. */
export const SPACING = /^margin(?:-(?:top|right|bottom|left))?$/
/** What sets a quote apart: its space and its line. */
export const QUOTE_STYLE = /^(?:(?:margin|padding)(?:-(?:top|right|bottom|left))?|border(?:-(?:top|right|bottom|left|width|style))?)$/

/** Nothing a value could reach out or hide anything with: no quote, colon, slash or escape. */
export const PLAIN_VALUE = /^[\w\s#%.,()+-]*$/
/** A margin below zero could draw a message's text over the page around it. */
const NEGATIVE = /(?:^|\s)-|\(/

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

function keptDeclarations(style: string | null, allowed: RegExp): string[] {
  return declarations(style).flatMap((declaration) => {
    const colon = declaration.indexOf(':')
    const name = declaration.slice(0, colon).trim().toLowerCase()
    const said = declaration.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim()
    const value = /^(?:margin|padding)/.test(name) ? plainZero(said) : said
    const kept = colon > 0 && allowed.test(name) && value !== '' && PLAIN_VALUE.test(value) && !(name.startsWith('margin') && NEGATIVE.test(value))
    return kept ? [`${name}: ${value}`] : []
  })
}

/** The declarations of `element`'s style that `allowed` names, as a `style`; `null` for none. */
export function keptStyle(element: Element, allowed: RegExp): string | null {
  const kept = keptDeclarations(element.getAttribute('style'), allowed)
  return kept.length > 0 ? kept.join('; ') : null
}

/** Whether `keptStyle` keeps all of `element`'s style. */
export function keepsWholeStyle(element: Element, allowed: RegExp): boolean {
  const style = element.getAttribute('style')
  return keptDeclarations(style, allowed).length === declarations(style).length
}
