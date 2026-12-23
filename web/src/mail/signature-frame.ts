/**
 * A signature shown as a mail client will, on white whatever the theme, in a frame of its own: no
 * script runs there (`sandbox`), its styles stay in it, and the page's CSP keeps its images to the
 * app's own and `data:` ones. The frame is only to look at: a click goes to what is around it.
 * `resolve` gives what a `cid:` image shows. `stop` ends following its width, for its height.
 */
export function signatureFrame(html: string, resolve: (contentId: string) => string | undefined): { frame: HTMLIFrameElement; stop: () => void } {
  const parsed = new window.DOMParser().parseFromString(html, 'text/html')
  for (const image of parsed.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? ''
    if (source.startsWith('cid:')) {
      image.setAttribute('src', resolve(source.slice('cid:'.length)) ?? '')
    }
  }
  const frame = document.createElement('iframe')
  // Same origin only so that its height can be read: without `allow-scripts` nothing in it runs.
  frame.setAttribute('sandbox', 'allow-same-origin')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.className = 'pointer-events-none block h-0 w-full rounded-sm bg-white'
  frame.srcdoc = `<!doctype html><meta name="color-scheme" content="light"><style>${STYLE}</style><body>${parsed.body.innerHTML}`
  const fit = (): void => {
    const body = frame.contentDocument?.body
    if (body !== undefined) {
      frame.style.height = `${String(Math.ceil(body.getBoundingClientRect().height))}px`
    }
  }
  frame.addEventListener('load', fit)
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
  observer?.observe(frame)
  return {
    frame,
    stop: () => {
      observer?.disconnect()
    },
  }
}

const STYLE = 'body{margin:0;padding:4px;display:flow-root;background:#fff;color:#000;font:14px/1.5 sans-serif;overflow-wrap:anywhere}img{max-width:100%}'

/** What a screen reader says a signature shown so is. */
export function signatureWords(html: string): string {
  const { body } = new window.DOMParser().parseFromString(html, 'text/html')
  // Cells and lines would run together.
  for (const element of body.querySelectorAll('br, p, div, td, th, li, h1, h2, h3, h4, h5, h6')) {
    element.after(' ')
  }
  return body.textContent.replace(/\s+/g, ' ').trim()
}
