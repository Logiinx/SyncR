import type { EditorView } from '@tiptap/pm/view'
import { Selection } from '@tiptap/pm/state'

// The place in the text nearest to a point of the screen. posAtCoords alone can answer a place with
// no text (beside a bullet, between two blocks), where a cursor can't be. In the same list item or
// table cell if it can: at the bottom of a cell, the text that follows is the next cell's.
export function clickedText(view: EditorView, at: { left: number; top: number }) {
  const found = view.posAtCoords(at)
  if (!found) return undefined
  const $pos = view.state.doc.resolve(found.pos)
  const after = Selection.findFrom($pos, 1, true)?.from
  const before = Selection.findFrom($pos, -1, true)?.from
  if (after === undefined || before === undefined) return after ?? before
  return $pos.sharedDepth(before) > $pos.sharedDepth(after) ? before : after
}
