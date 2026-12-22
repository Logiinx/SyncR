import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { getSchema, getText, getTextSerializersFromSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { history, undo } from '@tiptap/pm/history'
import { EditorState, Plugin, TextSelection } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/react'

// Text added at the end of a note by the quick card (addToNote.ts, quickCardSave.ts): nothing that
// was in the note may ever change.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/autoSync', () => ({ syncSoon: () => {} }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => null }))
vi.stubGlobal('window', new EventTarget())

const { addToEditor, addToNote, onAddToNote, withText } = await import('../src/addToNote')
const { db, saveNoteContent } = await import('../src/db')
const { saveQuickText } = await import('../src/quickCardSave')

const schema = getSchema([
  StarterKit, Details, DetailsSummary, DetailsContent, TaskList, TaskItem.configure({ nested: true }), Table, TableRow, TableCell, TableHeader,
])
type Blocks = JSONContent[]
const p = (text = ''): JSONContent => (text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' })
const list = (...items: Blocks): JSONContent => ({ type: 'bulletList', content: items.map((item) => ({ type: 'listItem', content: [item] })) })
const section = (title: string, ...content: Blocks): JSONContent => ({
  type: 'details',
  content: [{ type: 'detailsSummary', content: title ? [{ type: 'text', text: title }] : undefined }, { type: 'detailsContent', content }],
})
const table = (text: string): JSONContent => ({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(text)] }] }] })
const doc = (...content: Blocks): JSONContent => ({ type: 'doc', content })

// As the editor saves a note
const asNote = (content: JSONContent) => {
  const node = schema.nodeFromJSON(content)
  return { content: node.toJSON() as JSONContent, text: getText(node, { blockSeparator: '\n', textSerializers: getTextSerializersFromSchema(schema) }) }
}
// Just enough of an editor: its state, and dispatch
function open(content: JSONContent, plugins: Plugin[] = []) {
  const editor = {
    state: EditorState.create({ doc: schema.nodeFromJSON(content), plugins: [history(), ...plugins] }),
    view: { dispatch: (tr: EditorState['tr']) => void (editor.state = editor.state.apply(tr)) },
  }
  return editor as typeof editor & Pick<Editor, 'state' | 'view'>
}
const blocks = (editor: { state: EditorState }) => editor.state.doc.toJSON().content as Blocks

const word = fc.constantFrom('', 'milk', 'été', '👍', ' ', 'https://a.fr/b')
const leaf = word.map(p)
const block: fc.Arbitrary<JSONContent> = fc.oneof(
  { weight: 3, arbitrary: leaf },
  fc.array(leaf, { minLength: 1, maxLength: 3 }).map((items) => list(...items)),
  fc.tuple(word, fc.array(fc.oneof(leaf, leaf.map((one) => list(one))), { minLength: 1, maxLength: 3 })).map(([title, inside]) => section(title, ...inside)),
  word.map(table),
  fc.constant({ type: 'horizontalRule' }),
  word.map((text) => ({ type: 'codeBlock', content: text ? [{ type: 'text', text }] : undefined })),
)
const note = fc.array(block, { minLength: 1, maxLength: 5 }).map((all) => asNote(doc(...all)))
const typed = fc.array(word, { minLength: 1, maxLength: 4 }).map((lines) => lines.join('\n').trim() || 'x')
const isNew = (all: Blocks) => all.length === 1 && all[0].type === 'paragraph' && !all[0].content

describe('any note, any text', () => {
  it('keeps every block before the new text as it was, and adds only lines', () => {
    fc.assert(
      fc.property(note, typed, (before, text) => {
        const old = before.content.content!
        const after = withText(before, text)!.content.content!
        const kept = isNew(old) ? 0 : old.length
        expect(after.slice(0, kept)).toEqual(old.slice(0, kept))
        const added = after.slice(kept).map((one) => (one.content ?? []).map((piece) => piece.text).join(''))
        expect(after.slice(kept).every((one) => one.type === 'paragraph')).toBe(true)
        expect(added.join('\n').replace(/^\n/, '')).toBe(text)
      }),
      { numRuns: 500 },
    )
  })

  it('gives the same note and the same plain text, open in its editor or not', () => {
    fc.assert(
      fc.property(note, typed, (before, text) => {
        const editor = open(before.content)
        expect(addToEditor(editor, text, before.content)).toBe(true)
        expect(asNote(withText(before, text)!.content)).toEqual(asNote(editor.state.doc.toJSON()))
        expect(withText(before, text)!.text).toBe(asNote(editor.state.doc.toJSON()).text)
      }),
      { numRuns: 500 },
    )
  })

  it('Ctrl+Z in the open note takes out the new text only', () => {
    fc.assert(
      fc.property(note, typed, (before, text) => {
        const editor = open(before.content)
        // Typed just before, right where the text goes: still not the same step
        editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, schema.nodeFromJSON(p('typed'))))
        const then = blocks(editor)
        addToEditor(editor, text, before.content)
        undo(editor.state, editor.view.dispatch)
        expect(blocks(editor)).toEqual(then)
      }),
    )
  })
})

describe('where it goes', () => {
  const after = (...before: Blocks) => withText(asNote(doc(...before)), 'new')!.content.content!.slice(-3)

  it('leaves one empty line above, never two', () => {
    expect(after(p('a'))).toEqual([p('a'), p(), p('new')])
    expect(after(p('a'), p())).toEqual([p('a'), p(), p('new')])
  })

  it('goes after a section, list or table, not in it', () => {
    for (const last of [section('s', p('in')), list(p('one')), table('cell')]) {
      const [old, ...added] = after(last)
      expect(old.type).toBe(last.type)
      expect(added).toEqual([p(), p('new')])
    }
  })

  it('takes the place of a new note’s only empty line', () => {
    expect(withText({ content: null, text: '' }, 'new')).toEqual({ content: doc(p('new')), text: 'new' })
    expect(withText({ content: doc(p()), text: '' }, 'new')).toEqual({ content: doc(p('new')), text: 'new' })
  })

  it('leaves the cursor of the open note where it is', () => {
    const editor = open(doc(p('one'), p('two')))
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 9)))
    addToEditor(editor, 'new', null)
    expect(editor.state.selection.from).toBe(9)
  })
})

describe('an open note it could harm is left alone', () => {
  it('when one of the editor’s extensions would change something else', () => {
    const meddler = new Plugin({ appendTransaction: (trs, _old, state) => (trs.some((tr) => tr.docChanged) && state.doc.textContent.startsWith('one') ? state.tr.insertText('X', 1) : null) })
    const editor = open(doc(p('one')), [meddler])
    expect(addToEditor(editor, 'new', null)).toBe(false)
    expect(blocks(editor)).toEqual([p('one')])
  })

  it('when the saved note has something this version doesn’t know', () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const editor = open(doc(p()))
    expect(addToEditor(editor, 'new', doc({ type: 'fromTheFuture' }))).toBe(false)
    expect(blocks(editor)).toEqual([p()])
  })
})

describe('saving', () => {
  const add = (id: string, content: JSONContent) => db.notes.add({ id, title: null, ...asNote(content), createdAt: 1, updatedAt: 1 })
  beforeEach(() => Promise.all([db.notes.clear(), db.cards.clear()]))

  it('adds to a note that isn’t open, and says where', async () => {
    await add('n', doc(p('Shopping')))
    expect(await saveQuickText({ id: 'a1', text: 'milk', note: 'n' })).toBe('Shopping')
    const now = await db.notes.get('n')
    expect(now).toMatchObject({ content: doc(p('Shopping'), p(), p('milk')), text: 'Shopping\n\nmilk' })
    expect(now!.updatedAt).toBeGreaterThan(1)
    expect(await db.cards.count()).toBe(0)
  })

  it('sent twice, it’s added once', async () => {
    await add('n', doc(p('Shopping')))
    await saveQuickText({ id: 'b1', text: 'milk', note: 'n' })
    expect(await saveQuickText({ id: 'b1', text: 'milk', note: 'n' })).toBe('Shopping')
    expect((await db.notes.get('n'))!.text).toBe('Shopping\n\nmilk')
  })

  it('becomes a card when the note is gone', async () => {
    expect(await saveQuickText({ id: 'c1', text: 'milk', note: 'gone' })).toBe('Board (note not found)')
    expect(await db.cards.toArray()).toMatchObject([{ id: 'c1', text: 'milk' }])
    expect(await db.notes.count()).toBe(0)
  })

  it('becomes a card when the open note can’t take it', async () => {
    await add('n', doc(p('Shopping')))
    const stop = onAddToNote('n', async () => false)
    expect(await saveQuickText({ id: 'd1', text: 'milk', note: 'n' })).toBe('Board (note not changed)')
    stop()
    expect(await db.cards.count()).toBe(1)
    expect((await db.notes.get('n'))!.text).toBe('Shopping')
  })

  it('a failed save is told, and leaves no card behind', async () => {
    await add('n', doc(p('Shopping')))
    const stop = onAddToNote('n', () => Promise.reject(new Error('disk full')))
    await expect(saveQuickText({ id: 'e1', text: 'milk', note: 'n' })).rejects.toThrow('disk full')
    stop()
    expect(await db.cards.count()).toBe(0)
  })

  it('goes through the editor of an open note, and to the saved note once it’s closed', async () => {
    await add('n', doc(p('Shopping')))
    const inEditor = vi.fn(async () => true)
    const stop = onAddToNote('n', inEditor)
    await addToNote('n', 'f1', 'milk')
    expect(inEditor).toHaveBeenCalledOnce()
    expect((await db.notes.get('n'))!.text).toBe('Shopping')
    stop()
    await addToNote('n', 'f2', 'eggs')
    expect((await db.notes.get('n'))!.text).toBe('Shopping\n\neggs')
  })

  it('waits for the last save of an editor just closed: neither text is lost', async () => {
    await add('n', doc(p('Shopping')))
    const last = asNote(doc(p('Shopping'), p('typed last')))
    // A slow one: it writes long after the text came in
    const update = db.notes.update.bind(db.notes)
    vi.spyOn(db.notes, 'update').mockImplementationOnce((async (id: string, change: object) => {
      await new Promise((done) => setTimeout(done, 50))
      return update(id, change)
    }) as never)
    void saveNoteContent('n', last.content, last.text)
    await addToNote('n', 'g1', 'milk')
    await new Promise((done) => setTimeout(done, 80))
    expect((await db.notes.get('n'))!.text).toBe('Shopping\ntyped last\n\nmilk')
  })

  const moment = { title: 'Boss run', url: 'https://youtu.be/abcdefghijk?t=754', at: '12:34' }
  const address = { type: 'paragraph', content: [{ type: 'text', text: moment.url, marks: [{ type: 'link', attrs: { href: moment.url } }] }] }

  it('a moment of a video goes under the words, as a link of its own', async () => {
    await add('n', doc(p('Shopping')))
    await saveQuickText({ id: 'h1', text: 'Dodge left', note: 'n', moment })
    expect((await db.notes.get('n'))!.content).toEqual(doc(p('Shopping'), p(), p('Dodge left'), address))
    await saveQuickText({ id: 'h2', text: 'Dodge left', moment })
    expect((await db.cards.get('h2'))!.content).toEqual(doc(p('Dodge left'), address))
  })

  it('a moment without words is only its link', async () => {
    await saveQuickText({ id: 'i1', text: '', moment })
    expect((await db.cards.get('i1'))!.content).toEqual(doc(address))
  })

  it('link cards off: the video’s title too', async () => {
    vi.stubGlobal('localStorage', { getItem: () => '{"style":"off"}' })
    await saveQuickText({ id: 'j1', text: 'Dodge left', moment })
    vi.stubGlobal('localStorage', undefined)
    expect((await db.cards.get('j1'))!.content).toEqual(doc(p('Dodge left'), p('Boss run'), address))
  })
})
