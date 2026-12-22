import { describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { history, undo } from '@tiptap/pm/history'
import { changeTo } from '../src/outsideChange'

// An edit from the other device arriving in the open note (outsideChange.ts)

const schema = getSchema([StarterKit])
const p = (text: string): JSONContent => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : undefined })
const list = (...items: string[]): JSONContent => ({ type: 'bulletList', content: items.map((text) => ({ type: 'listItem', content: [p(text)] })) })
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const open = (content: JSONContent) => EditorState.create({ doc: schema.nodeFromJSON(content), plugins: [history()] })
const lines = (state: EditorState) => state.doc.textBetween(0, state.doc.content.size, '|')

const receive = (state: EditorState, content: JSONContent) => {
  const tr = changeTo(state, content)
  return tr ? state.apply(tr.setMeta('addToHistory', false)) : state
}

describe('an edit from the other device in the open note', () => {
  it('is never undone by Ctrl+Z here, which undoes what was typed here', () => {
    let state = open(doc(p('one'), p('two'), p('three')))
    state = state.apply(state.tr.insertText(' typed', 4))
    state = receive(state, doc(p('one typed'), p('two'), p('three phone')))
    undo(state, (tr) => (state = state.apply(tr)))
    expect(lines(state)).toBe('one|two|three phone')
  })

  it('leaves the cursor where it is', () => {
    let state = open(doc(p('one'), p('two'), p('three')))
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 7)))
    state = receive(state, doc(p('one'), p('two'), p('three phone')))
    expect(state.selection.from).toBe(7)
  })

  it('changes nothing when the text is the same', () => {
    expect(changeTo(open(doc(p('one'))), doc(p('one')))).toBe(null)
  })

  it('always ends with exactly the text that arrived', () => {
    const word = fc.constantFrom('', 'a', 'aa', 'aaa', 'ab', 'b')
    const block = fc.oneof(word.map(p), fc.array(word, { minLength: 1, maxLength: 3 }).map((items) => list(...items)))
    const note = fc.array(block, { minLength: 1, maxLength: 5 }).map((blocks) => doc(...blocks))
    fc.assert(
      fc.property(note, note, (before, after) => {
        expect(receive(open(before), after).doc.eq(schema.nodeFromJSON(after))).toBe(true)
      }),
      { numRuns: 500 },
    )
  })
})
