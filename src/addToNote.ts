import type { Editor, JSONContent } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { changeSavedNote, db } from './db'
import { textDoc } from './textDoc'

// Adds plain text at the very end of a note, from outside its editor (the quick card,
// quickCardSave.ts): after everything else, never inside a section, list or table that ends the
// note, with one empty line above. Nothing that was in the note may change: if it would, the note
// isn't touched. An open note gets it through its editor, so text being typed there is kept.

const isEmptyLine = (block?: JSONContent) => block?.type === 'paragraph' && !block.content?.length

// Nothing in it, or just the empty line every new note has: the text takes its place
const isEmptyNote = (blocks: JSONContent[]) => !blocks.length || (blocks.length === 1 && isEmptyLine(blocks[0]))

// The blocks to put after these
function blocksFor(before: JSONContent[], text: string): JSONContent[] {
  const lines = textDoc(text).content!
  return isEmptyNote(before) || isEmptyLine(before.at(-1)) ? lines : [{ type: 'paragraph' }, ...lines]
}

// The whole old note is still there, unchanged, in front
export function keepsAll(before: JSONContent[], after: JSONContent[]) {
  return isEmptyNote(before) || JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before)
}

// A saved note with the text added, and its plain-text copy as the editor would write it (each
// block on a line of its own). null: it can't be done without changing the note.
export function withText(note: { content: JSONContent | null; text: string }, text: string) {
  const before = note.content?.content ?? []
  const add = blocksFor(before, text)
  const old = isEmptyNote(before) ? [] : before
  const content: JSONContent = { ...note.content, type: 'doc', content: [...old, ...add] }
  if (!keepsAll(before, content.content!)) return null
  const lines = add.map((block) => (block.content ?? []).map((piece) => piece.text).join(''))
  return { content, text: [...(old.length ? [note.text] : []), ...lines].join('\n') }
}

// The same in an open note. One undo step of its own; the cursor stays where it is.
// saved: the note as last saved. False: nothing was changed.
export function addToEditor(editor: Pick<Editor, 'state' | 'view'>, text: string, saved: JSONContent | null) {
  const { state } = editor
  try {
    // Something this version of the app doesn't know: the editor shows the note without it, and
    // saving that would lose it
    if (saved) state.schema.nodeFromJSON(saved)
    const before: JSONContent[] = state.doc.toJSON().content ?? []
    const add = blocksFor(before, text).map((block) => state.schema.nodeFromJSON(block))
    const end = state.doc.content.size
    const tr = isEmptyNote(before) ? state.tr.replaceWith(0, end, add) : state.tr.insert(end, add)
    // With what the editor's own extensions would add to it
    const after: JSONContent[] = state.applyTransaction(tr).state.doc.toJSON().content
    if (!keepsAll(before, after)) return false
    editor.view.dispatch(closeHistory(tr))
    return true
  } catch (error) {
    console.error('Text not added to the open note', error)
    return false
  }
}

// The open notes, each with its editor's way in (NoteEditor.tsx). It answers once saved.
type AddHere = (id: string, text: string, saved: JSONContent | null) => Promise<boolean>
const openNotes = new Map<string, AddHere>()

export function onAddToNote(noteId: string, add: AddHere) {
  openNotes.set(noteId, add)
  return () => {
    if (openNotes.get(noteId) === add) openNotes.delete(noteId)
  }
}

// id: the text's own, so asked twice it's still added once to an open note.
// False: the note is gone, or left as it was. An error: it couldn't be saved.
export async function addToNote(noteId: string, id: string, text: string) {
  const note = await db.notes.get(noteId)
  if (!note) return false
  const open = openNotes.get(noteId)
  if (!open) return changeSavedNote(noteId, (now) => withText(now, text))
  // Read again: deleted meanwhile, its editor saved nothing
  return (await open(id, text, note.content)) && !!(await db.notes.get(noteId))
}
