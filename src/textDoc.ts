import type { JSONContent } from '@tiptap/react'

// Plain text as a note's or card's content: one paragraph per line, web addresses as links (what
// typing or pasting them in the editor gives). For text that comes in without an editor.

const ADDRESS = /https?:\/\/[^\s<>"“”«»]+/gi

// A sentence's end isn't part of the address, nor a ")" opened before it: "(see https://a.b/c)."
function withoutEnd(address: string) {
  let end = address
  for (;;) {
    const last = end.at(-1) ?? ''
    const opened = last === ')' && end.split('(').length >= end.split(')').length
    if (!'.,;:!?)]\'’…'.includes(last) || opened || !last) return end
    end = end.slice(0, -1)
  }
}

function line(text: string): JSONContent[] {
  const pieces: JSONContent[] = []
  let done = 0
  const add = (to: number, href?: string) => {
    if (to > done) pieces.push({ type: 'text', text: text.slice(done, to), ...(href && { marks: [{ type: 'link', attrs: { href } }] }) })
    done = to
  }
  for (const match of text.matchAll(ADDRESS)) {
    const address = withoutEnd(match[0])
    if (!URL.canParse(address)) continue
    add(match.index)
    add(match.index + address.length, address)
  }
  add(text.length)
  return pieces
}

// The other way: a block's words, whatever is in it
export const wordsIn = (node: JSONContent): string => node.text ?? (node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(wordsIn).join(''))

export function textDoc(text: string): JSONContent {
  return {
    type: 'doc',
    content: text.split(/\r\n|\r|\n/).map((one) => (one ? { type: 'paragraph', content: line(one) } : { type: 'paragraph' })),
  }
}
