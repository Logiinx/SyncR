import type { Editor, JSONContent } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as PMNode } from '@tiptap/pm/model'
import { changeSavedNote, db } from './db'
import { momentsText } from './momentsCard'
import { textDoc } from './textDoc'

// Adds plain text at the very end of a note, from outside its editor (the quick card,
// quickCardSave.ts): after everything else, never inside a section, list or table that ends the
// note, with one empty line above. Nothing that was in the note may change: if it would, the note
// isn't touched. An open note gets it through its editor, so text being typed there is kept.
// A moment of a video (momentsCard.ts) comes as a card holding just that one: it goes in the note's
// card of the same video, wherever that is, at its place by time; without one, at the end like text.
export type Added = string | JSONContent

const isEmptyLine = (block?: JSONContent) => block?.type === 'paragraph' && !block.content?.length

// Nothing in it, or just the empty line every new note has: the text takes its place
const isEmptyNote = (blocks: JSONContent[]) => !blocks.length || (blocks.length === 1 && isEmptyLine(blocks[0]))

// The blocks to put after these. Under a card, an empty line to write on, as the editor would add.
function blocksFor(before: JSONContent[], added: Added): JSONContent[] {
  const lines = typeof added === 'string' ? textDoc(added).content! : [added, { type: 'paragraph' }]
  return isEmptyNote(before) || isEmptyLine(before.at(-1)) ? lines : [{ type: 'paragraph' }, ...lines]
}

const sameVideo = (block: JSONContent, card: JSONContent) => block.type === 'videoMoments' && block.attrs?.video === card.attrs?.video
const placeOf = (times: number[], at: number) => {
  const later = times.findIndex((time) => time > at)
  return later < 0 ? times.length : later
}

// The blocks with the moment in their first card of the same video, and that card before and
// after. null: there's none.
function mergeMoment(blocks: JSONContent[], card: JSONContent): { blocks: JSONContent[]; was: JSONContent; now: JSONContent } | null {
  for (const [i, block] of blocks.entries()) {
    const put = (changed: JSONContent) => blocks.map((one, j) => (j === i ? changed : one))
    if (sameVideo(block, card)) {
      const moment = card.content![0]
      const place = placeOf((block.content ?? []).map((one) => one.attrs?.at ?? 0), moment.attrs!.at)
      const now = { ...block, content: (block.content ?? []).toSpliced(place, 0, moment) }
      return { blocks: put(now), was: block, now }
    }
    const inside = block.content && mergeMoment(block.content, card)
    if (inside) return { ...inside, blocks: put({ ...block, content: inside.blocks }) }
  }
  return null
}

// The whole old note is still there, unchanged, in front
export function keepsAll(before: JSONContent[], after: JSONContent[]) {
  return isEmptyNote(before) || JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before)
}

// A saved note with the text or moment added, and its plain-text copy as the editor would write it (each
// block on a line of its own). null: it can't be done without changing the note.
export function withText(note: { content: JSONContent | null; text: string }, added: Added) {
  const before = note.content?.content ?? []
  const merged = typeof added === 'string' ? null : mergeMoment(before, added)
  if (merged) {
    const [was, now] = [momentsText(merged.was), momentsText(merged.now)]
    const text = note.text.includes(was) ? note.text.replace(was, () => now) : `${note.text}\n${now}`
    return { content: { ...note.content, type: 'doc', content: merged.blocks }, text }
  }
  const add = blocksFor(before, added)
  const old = isEmptyNote(before) ? [] : before
  const content: JSONContent = { ...note.content, type: 'doc', content: [...old, ...add] }
  if (!keepsAll(before, content.content!)) return null
  const lines = add.map((block) => (block.type === 'videoMoments' ? momentsText(block) : (block.content ?? []).map((piece) => piece.text).join('')))
  return { content, text: [...(old.length ? [note.text] : []), ...lines].join('\n') }
}

// Where the moment goes in an open note that has a card of its video (mergeMoment finds the same one)
function momentPlace(doc: PMNode, card: JSONContent) {
  let place = -1
  doc.descendants((node, pos) => {
    if (place >= 0) return false
    if (node.type.name !== 'videoMoments' || node.attrs.video !== card.attrs?.video) return true
    const index = placeOf(node.children.map((one) => one.attrs.at), card.content![0].attrs!.at)
    place = node.children.slice(0, index).reduce((at, one) => at + one.nodeSize, pos + 1)
    return false
  })
  return place
}

// The same in an open note. One undo step of its own; the cursor stays where it is.
// saved: the note as last saved. False: nothing was changed.
export function addToEditor(editor: Pick<Editor, 'state' | 'view'>, added: Added, saved: JSONContent | null) {
  const { state } = editor
  try {
    // Something this version of the app doesn't know: the editor shows the note without it, and
    // saving that would lose it
    if (saved) state.schema.nodeFromJSON(saved)
    const before: JSONContent[] = state.doc.toJSON().content ?? []
    const merged = typeof added === 'string' ? null : mergeMoment(before, added)
    let tr = state.tr
    if (merged) {
      const place = momentPlace(state.doc, added as JSONContent)
      tr = tr.insert(place, state.schema.nodeFromJSON((added as JSONContent).content![0]))
    } else {
      const add = blocksFor(before, added).map((block) => state.schema.nodeFromJSON(block))
      const end = state.doc.content.size
      tr = isEmptyNote(before) ? tr.replaceWith(0, end, add) : tr.insert(end, add)
    }
    // With what the editor's own extensions would add to it
    const after: JSONContent[] = state.applyTransaction(tr).state.doc.toJSON().content
    const kept = merged ? state.schema.nodeFromJSON({ type: 'doc', content: merged.blocks }).toJSON().content : before
    if (!keepsAll(kept, after)) return false
    editor.view.dispatch(closeHistory(tr))
    return true
  } catch (error) {
    console.error('Text not added to the open note', error)
    return false
  }
}

// The open notes, each with its editor's way in (NoteEditor.tsx). It answers once saved.
type AddHere = (id: string, added: Added, saved: JSONContent | null) => Promise<boolean>
const openNotes = new Map<string, AddHere>()

export function onAddToNote(noteId: string, add: AddHere) {
  openNotes.set(noteId, add)
  return () => {
    if (openNotes.get(noteId) === add) openNotes.delete(noteId)
  }
}

// id: the text's own, so asked twice it's still added once to an open note.
// False: the note is gone, or left as it was. An error: it couldn't be saved.
export async function addToNote(noteId: string, id: string, added: Added) {
  const note = await db.notes.get(noteId)
  if (!note) return false
  const open = openNotes.get(noteId)
  if (!open) return changeSavedNote(noteId, (now) => withText(now, added))
  // Read again: deleted meanwhile, its editor saved nothing
  return (await open(id, added, note.content)) && !!(await db.notes.get(noteId))
}
