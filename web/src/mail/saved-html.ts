import type { Editor } from '@tiptap/react'
import { DOMSerializer, type Node as DocNode } from '@tiptap/pm/model'

import { pageHtml } from './page-html.ts'
import { SIGNATURE_MARK } from './signature.ts'

/** A paragraph with nothing its item or cell would not have without it. */
function isPlainLine(element: Element | undefined): element is HTMLElement {
  return element?.tagName === 'P' && element.getAttribute('style') === 'margin: 0px;'
}

/** Whether nothing in `cell` shows, so that a row of such cells would be as flat as their padding. */
function isBlank(cell: Element): boolean {
  return cell.childNodes.length === 0 && !cell.hasAttribute('height') && !(cell.getAttribute('style') ?? '').includes('height')
}

/** Whether the last thing in `line` is a break, whatever look it has. */
function endsInBreak(line: Element): boolean {
  let last: ChildNode | null = line.lastChild
  while (last !== null && last.nodeName !== 'BR') {
    last = last.lastChild
  }
  return last !== null
}

/** The signatures of `body` that `doc` keeps as they are, not those it holds as text. */
function keptSignatures(doc: DocNode, body: Element): Element[] {
  const blocks = Array.from(body.querySelectorAll(`[${SIGNATURE_MARK}]`)).filter((block) => block.parentElement?.closest(`[${SIGNATURE_MARK}]`) === null)
  const types: string[] = []
  doc.descendants(({ type }) => {
    const signature = type.name === 'signature' || type.name === 'keptSignature'
    if (signature) {
      types.push(type.name)
    }
    return !signature
  })
  return blocks.filter((_block, index) => types[index] === 'keptSignature')
}

/** The spaces of `line` that a page would leave out, one after another or first on its line, as ones it shows. */
function keepSpaces(line: Element): void {
  const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let dropped = true
  while (nodes.nextNode()) {
    const { currentNode: node } = nodes
    if (node.nodeType === window.Node.TEXT_NODE) {
      node.nodeValue = (node.nodeValue ?? '').replace(/./gs, (character) => {
        const shown = character === ' ' && dropped ? '\u00a0' : character
        dropped = shown === ' '
        return shown
      })
    } else if (/^(?:BR|IMG)$/.test(node.nodeName)) {
      dropped = node.nodeName === 'BR'
    }
  }
}

/**
 * The editor's HTML as a message carries it, so that it shows there what the editor shows: a blank
 * line, or one ended by a break, gets the `<br>` without which it has no height, and the text of
 * an item or a cell alone in it goes without the paragraph the editor puts around it. Its spaces
 * all show. A signature kept as it is (`KeptSignature`) stays so.
 */
export function savedHtml({ state: { doc, schema } }: Editor): string {
  // An inert document: nothing in it loads.
  const page = document.implementation.createHTMLDocument()
  page.body.append(DOMSerializer.fromSchema(schema).serializeFragment(doc.content, { document: page }))
  const kept = keptSignatures(doc, page.body)
  const own = (selector: string): Element[] =>
    Array.from(page.body.querySelectorAll(selector)).filter((element) => !kept.some((block) => block.contains(element)))

  for (const line of own('p, h1, h2, h3, h4, h5, h6')) {
    if (line.lastChild === null || endsInBreak(line)) {
      line.append(page.createElement('br'))
    }
  }
  for (const line of own('p, h1, h2, h3, h4, h5, h6')) {
    keepSpaces(line)
  }
  for (const item of own('li')) {
    const [first, ...others] = item.children
    if (isPlainLine(first) && others.every((other) => /^[OU]L$/.test(other.tagName))) {
      first.replaceWith(...first.childNodes)
    }
  }
  for (const cell of own('td, th')) {
    const [only, ...others] = cell.children
    if (isPlainLine(only) && others.length === 0) {
      only.replaceWith(...(only.textContent === '' && only.children.length === 1 && only.firstElementChild?.tagName === 'BR' ? [] : only.childNodes))
    }
  }
  for (const row of own('tr')) {
    if (Array.from(row.children).every(isBlank) && !row.hasAttribute('height')) {
      row.firstElementChild?.append(page.createElement('br'))
    }
  }
  return pageHtml(page.body)
}
