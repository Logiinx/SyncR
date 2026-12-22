import type { Editor, JSONContent } from '@tiptap/react'
import type { EditorState, Transaction } from '@tiptap/pm/state'

// Shows a version that came from outside (sync, a restored one) in an open note or card.
// Only the part that differs is replaced, so the cursor and the open sections stay as they are.
// It isn't an undo step: Ctrl+Z undoes what was typed here, never the other device's edit
// (undoing it was then saved and synced, so that edit was gone on both).

// Changes made here on purpose (a version restored from History, a picture put back on a card):
// these can be undone in the text. By note or card id, set just before saving.
const undoable = new Set<string>()
export const markUndoable = (id: string) => void undoable.add(id)

// The change from what the editor shows to `content`; null when they're the same
export function changeTo(state: EditorState, content: JSONContent): Transaction | null {
  const doc = state.schema.nodeFromJSON(content)
  const start = state.doc.content.findDiffStart(doc.content)
  const end = state.doc.content.findDiffEnd(doc.content)
  if (start === null || !end) return null
  // "aa" → "aaa": the same letters count from both sides, so the two ends can cross
  const overlap = Math.max(0, start - Math.min(end.a, end.b))
  try {
    const tr = state.tr.replace(start, end.a + overlap, doc.slice(start, end.b + overlap))
    if (tr.doc.eq(doc)) return tr
  } catch {
    // The piece doesn't fit there on its own: the whole text below
  }
  return state.tr.replaceWith(0, state.doc.content.size, doc.content)
}

export function showOutsideChange(editor: Editor, id: string, content: JSONContent) {
  const canUndo = undoable.delete(id)
  let tr: Transaction | null
  try {
    tr = changeTo(editor.state, content)
  } catch {
    // Something this version of the app doesn't know: the editor's own way of dealing with it
    editor.commands.setContent(content, { emitUpdate: false })
    return
  }
  if (tr) editor.view.dispatch(tr.setMeta('addToHistory', canUndo).setMeta('preventUpdate', true))
}
