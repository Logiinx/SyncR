import { describe, expect, it } from 'vitest'
import { getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { linesBetween } from '../src/lineBreaks'
import { joinsList } from '../src/lists'

const schema = getSchema([StarterKit])
const p = (text: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const numbered = (start: number, ...items: string[]): JSONContent => ({
  type: 'orderedList',
  attrs: { start },
  content: items.map((text) => ({ type: 'listItem', content: [p(text)] })),
})
const doc = (...content: JSONContent[]) => schema.nodeFromJSON({ type: 'doc', content })

// "N." then Enter: `at` is which block holds it
const joins = (number: number, at: number, ...content: JSONContent[]) => {
  const node = doc(...content)
  let pos = 1
  for (let i = 0; i < at; i++) pos += node.child(i).nodeSize
  return joinsList(node.resolve(pos), number)
}

describe('"3." then Enter next to another numbered list (lists.ts)', () => {
  it('goes on with the list above when its number follows', () => {
    expect(joins(3, 1, numbered(1, 'a', 'b'), p('3.'))).toBe('above')
    expect(joins(7, 1, numbered(5, 'a', 'b'), p('7.'))).toBe('above')
  })

  it('starts its own list otherwise, so the other keeps its numbers', () => {
    expect(joins(5, 1, numbered(1, 'a', 'b'), p('5.'))).toBe(null)
    expect(joins(1, 1, numbered(1, 'a', 'b'), p('1.'))).toBe(null)
    expect(joins(3, 0, p('3.'), numbered(1, 'a'))).toBe(null)
    expect(joins(1, 0, p('1.'))).toBe(null)
  })

  it('joins the list right below that starts at the same number', () => {
    expect(joins(1, 0, p('1.'), numbered(1, 'a'))).toBe('below')
  })
})

describe('text as plain lines (lineBreaks.ts)', () => {
  it('keeps a line break as a line', () => {
    const node = doc({ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] }, p('three'))
    expect(linesBetween(node, 0, node.content.size)).toBe('one\ntwo\nthree')
  })
})
