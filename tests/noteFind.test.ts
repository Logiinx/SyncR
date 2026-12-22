import { describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

// Find in the open note (noteFind.ts)

vi.mock('../src/noteLinks', () => ({ showSpot: () => {} })) // only scrolls the page

const { findMatches, findState, findText, NoteFind, stepFind } = await import('../src/noteFind')

const schema = getSchema([StarterKit])
const p = (text: string): JSONContent => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined })
const doc = (...content: JSONContent[]) => schema.nodeFromJSON({ type: 'doc', content })
const found = (node: ReturnType<typeof doc>, query: string) => findMatches(node, query).map(({ from, to }) => node.textBetween(from, to, '|', ' '))

// Just enough of an editor: its state, and dispatch
function open(node: ReturnType<typeof doc>) {
  const plugins = NoteFind.config.addProseMirrorPlugins!.call({} as never)
  const editor = {
    state: EditorState.create({ doc: node, plugins }),
    view: { dispatch: (tr: EditorState['tr']) => void (editor.state = editor.state.apply(tr)) },
  }
  return editor as typeof editor & Editor
}
const now = (editor: { state: EditorState }) => {
  const { matches, at } = findState(editor.state)
  return `${at + 1}/${matches.length}`
}

describe('what is found', () => {
  it('ignores case and accents, both ways', () => {
    expect(found(doc(p('Été, ete, ÉTÉ')), 'ete')).toEqual(['Été', 'ete', 'ÉTÉ'])
    expect(found(doc(p('ete')), 'Été')).toEqual(['ete'])
  })

  it('takes the text exactly as typed, not word by word', () => {
    expect(found(doc(p('new filter'), p('filter new')), 'new filter')).toEqual(['new filter'])
  })

  it('takes special spaces and curly quotes for normal ones', () => {
    expect(found(doc(p('10\u00a0% de l’eau')), '10 %')).toEqual(['10\u00a0%'])
    expect(found(doc(p('10 % de l’eau')), "l'eau")).toEqual(['l’eau'])
  })

  it('finds text that is partly bold', () => {
    const line = { type: 'paragraph', content: [{ type: 'text', text: 'fil' }, { type: 'text', text: 'ter', marks: [{ type: 'bold' }] }] }
    expect(found(doc(line), 'filter')).toEqual(['filter'])
  })

  it('never joins the end of a line with the next one', () => {
    expect(found(doc(p('fil'), p('ter')), 'filter')).toEqual([])
  })

  it('finds nothing for an empty text or only spaces', () => {
    expect(found(doc(p('a  b')), '')).toEqual([])
    expect(found(doc(p('a  b')), '  ')).toEqual([])
  })

  it('marks every place, never two on top of each other', () => {
    const letters = fc.string({ unit: fc.constantFrom('a', 'b', 'é', 'E', ' ', '’', '😀', 'İ'), maxLength: 12 })
    fc.assert(
      fc.property(fc.array(letters, { minLength: 1, maxLength: 5 }), fc.string({ unit: fc.constantFrom('a', 'b', 'e', "'"), minLength: 1, maxLength: 2 }), (texts, query) => {
        const node = doc(...texts.map(p))
        const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'")
        const matches = findMatches(node, query)
        for (const { from, to } of matches) expect(plain(node.textBetween(from, to))).toBe(query)
        matches.slice(1).forEach((match, i) => expect(match.from).toBeGreaterThanOrEqual(matches[i].to))
        expect(matches.length).toBe(texts.reduce((sum, text) => sum + plain(text).split(query).length - 1, 0))
      }),
    )
  })
})

describe('the current match', () => {
  const note = () => open(doc(p('one a'), p('two a'), p('three a')))

  it('starts from the place given, and goes round both ways', () => {
    const editor = note()
    findText(editor, 'a', 8)
    expect(now(editor)).toBe('2/3')
    stepFind(editor, 1)
    stepFind(editor, 1)
    expect(now(editor)).toBe('1/3')
    stepFind(editor, -1)
    expect(now(editor)).toBe('3/3')
  })

  it('goes back to the first when nothing follows', () => {
    const editor = note()
    findText(editor, 'one', 15)
    expect(now(editor)).toBe('1/1')
  })

  it('stays the same one when text is added before it', () => {
    const editor = note()
    findText(editor, 'a', 8)
    editor.view.dispatch(editor.state.tr.insertText('a a ', 1))
    expect(now(editor)).toBe('4/5')
  })

  it('moves on to the next one when it is deleted, and can come to none', () => {
    const editor = note()
    findText(editor, 'a', 8)
    const { from, to } = findState(editor.state).matches[1]
    editor.view.dispatch(editor.state.tr.delete(from, to))
    expect(now(editor)).toBe('2/2')
    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.content.size))
    expect(now(editor)).toBe('0/0')
    stepFind(editor, 1)
    expect(now(editor)).toBe('0/0')
  })

  it('leaves no marks once the search is closed', () => {
    const editor = note()
    findText(editor, 'a')
    findText(editor, '')
    editor.view.dispatch(editor.state.tr.insertText('a', 1))
    expect(findState(editor.state)).toMatchObject({ query: '', matches: [], at: -1 })
  })
})
