import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { JSONContent } from '@tiptap/core'
import { textDoc } from '../src/textDoc'

// The quick card: text turned into a card's content (textDoc.ts), saved once (createCard)

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => null }))
vi.stubGlobal('window', new EventTarget())

const { createCard, db } = await import('../src/db')

const lines = (doc: JSONContent) => doc.content!.map((p) => (p.content ?? []).map((piece) => piece.text).join(''))
const links = (text: string) =>
  textDoc(text).content!.flatMap((p) => p.content ?? []).filter((piece) => piece.marks).map((piece) => [piece.text, piece.marks![0].attrs!.href])

describe('text to a card', () => {
  it('keeps every character, one paragraph per line, no empty text', () => {
    const part = fc.constantFrom('https://a.fr/b', 'http://', '(', ')', '.', ' ', '\n', 'é', '👍', '«', 'word')
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.array(part).map((parts) => parts.join(''))), (text) => {
        const doc = textDoc(text)
        expect(lines(doc)).toEqual(text.split(/\r\n|\r|\n/))
        for (const p of doc.content!) for (const piece of p.content ?? []) expect(piece.text).not.toBe('')
      }),
    )
  })

  it('makes web addresses links, without the sentence around them', () => {
    expect(links('see https://a.fr/x?y=1, then (https://b.fr/c).')).toEqual([['https://a.fr/x?y=1', 'https://a.fr/x?y=1'], ['https://b.fr/c', 'https://b.fr/c']])
    expect(links('https://en.wikipedia.org/wiki/Mercury_(planet)')).toEqual([['https://en.wikipedia.org/wiki/Mercury_(planet)', 'https://en.wikipedia.org/wiki/Mercury_(planet)']])
    expect(links('a.b, https:// and javascript:alert(1)')).toEqual([])
  })
})

describe('saving it', () => {
  beforeEach(() => db.cards.clear())
  const card = (id: string, text: string) => createCard({ id, content: textDoc(text), text, priority: false })

  it('sent twice makes one card, and brings nothing back', async () => {
    await card('one', 'milk')
    await db.cards.update('one', { text: 'milk, eggs', deleted: true })
    await card('one', 'milk')
    expect(await db.cards.toArray()).toMatchObject([{ id: 'one', text: 'milk, eggs', deleted: true }])
  })

  it('goes to the bottom of the Board', async () => {
    await card('one', 'milk')
    await card('two', 'bread')
    const all = (await db.cards.toArray()).sort((a, b) => a.order - b.order)
    expect(all.map((one) => one.id)).toEqual(['one', 'two'])
  })
})
