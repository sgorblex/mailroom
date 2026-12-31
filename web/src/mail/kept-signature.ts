import { Node } from '@tiptap/react'
import type { Node as DocNode } from '@tiptap/pm/model'

import { signatureFrame, signatureWords } from './signature-frame.ts'
import { isEditable } from './editable.ts'
import { SIGNATURE_MARK } from './signature.ts'

/**
 * A signature the editor cannot hold (`isEditable`): one piece, shown as it will arrive, that can be
 * removed or swapped but not changed, so its HTML stays as it is. That HTML goes out as the
 * document's own: it is the server's, sanitised, and never a paste's (`pastedHtml`).
 */
export const KeptSignature = Node.create<{ resolve: (contentId: string) => string | undefined }>({
  name: 'keptSignature',
  group: 'block',
  atom: true,
  selectable: true,
  addOptions: () => ({ resolve: () => undefined }),
  addAttributes: () => ({ html: { default: '', rendered: false, parseHTML: (element: HTMLElement) => element.innerHTML } }),
  parseHTML: () => [
    // Before `SignatureBlock`'s own rule for the same block.
    { tag: `div[${SIGNATURE_MARK}]`, priority: 60, getAttrs: (element) => (isEditable(element.innerHTML) ? false : null) },
  ],
  renderHTML: ({ node }) => {
    const { body } = new window.DOMParser().parseFromString(`<div ${SIGNATURE_MARK}="">${htmlOf(node)}</div>`, 'text/html')
    return body.firstElementChild as HTMLElement
  },
  addNodeView() {
    const { resolve } = this.options
    return ({ node }) => {
      const dom = document.createElement('div')
      dom.contentEditable = 'false'
      dom.setAttribute(SIGNATURE_MARK, '')
      dom.setAttribute('role', 'img')
      dom.setAttribute('aria-label', signatureWords(htmlOf(node)))
      const { frame, stop } = signatureFrame(htmlOf(node), resolve)
      dom.append(frame)
      return { dom, ignoreMutation: () => true, destroy: stop }
    }
  },
})

function htmlOf(node: DocNode): string {
  return String(node.attrs['html'])
}

/**
 * Pasted HTML, its signature blocks left as text like any other unless the editor holds them all:
 * what a `KeptSignature` keeps as it is comes from the server alone.
 */
export function pastedHtml(html: string): string {
  const blocks = new window.DOMParser().parseFromString(html, 'text/html').querySelectorAll(`[${SIGNATURE_MARK}]`)
  return Array.from(blocks).every((block) => isEditable(block.innerHTML)) ? html : html.replace(new RegExp(SIGNATURE_MARK, 'gi'), 'data-pasted')
}
