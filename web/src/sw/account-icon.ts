/**
 * A new mail notification's icon for a user of several accounts: the account's initial on its
 * colour, so that notifications tell accounts apart at a glance. Drawn here, in the service worker
 * or a page, as a `data:` URL: the server keeps no such picture.
 */

/** The accounts' colours (`ACCOUNT_COLOURS`), as their dots are on the light theme: dark enough
 * for white text. */
const FILL: Record<string, string> = {
  slate: '#475569',
  red: '#dc2626',
  orange: '#c2410c',
  amber: '#b45309',
  green: '#15803d',
  teal: '#0f766e',
  sky: '#0369a1',
  blue: '#2563eb',
  violet: '#7c3aed',
  pink: '#db2777',
}
/** An account without a colour: a grey none of them is. */
const NO_COLOUR = '#52525b'

const SIZE = 192

/** The first letter of an account's name (or digit, or whatever it starts with), upper case. */
export function initialOf(name: string): string {
  const [first = ''] = name.trim()
  return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? first).toUpperCase()
}

export function fillOf(colour: string | null): string {
  return (colour === null ? undefined : FILL[colour]) ?? NO_COLOUR
}

/** The icon as a PNG's `data:` URL; null where the browser cannot draw one (no OffscreenCanvas),
 * whose notifications keep the app's icon. */
export async function accountIcon(name: string, colour: string | null): Promise<string | null> {
  try {
    const canvas = new OffscreenCanvas(SIZE, SIZE)
    const context = canvas.getContext('2d')
    if (context === null) {
      return null
    }
    context.fillStyle = fillOf(colour)
    context.beginPath()
    context.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, 2 * Math.PI)
    context.fill()
    context.fillStyle = '#ffffff'
    context.font = `600 ${String(SIZE * 0.55)}px system-ui, sans-serif`
    context.textAlign = 'center'
    context.textBaseline = 'alphabetic'
    const initial = initialOf(name)
    // Centred on the letter itself: the font's own middle leaves capitals high or low.
    const { actualBoundingBoxAscent: above, actualBoundingBoxDescent: below } = context.measureText(initial)
    context.fillText(initial, SIZE / 2, SIZE / 2 + (above - below) / 2)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    return `data:image/png;base64,${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`
  } catch {
    return null
  }
}
