/** The HTML of `body`, a preformatted text's first line, when blank, as a page reads it back: it leaves one line's end out there. */
export function pageHtml(body: HTMLElement): string {
  for (const text of body.querySelectorAll('pre')) {
    if (text.firstChild?.nodeValue?.startsWith('\n') === true) {
      text.prepend('\n')
    }
  }
  return body.innerHTML
}
