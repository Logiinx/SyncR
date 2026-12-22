import { Extension, type Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { fold } from './foldText'
import { showSpot } from './noteLinks'

// Find in the open note (Ctrl+F): every place the text is found is marked, one of them is the
// current one. The marks are decorations, never saved in the note. The note can change meanwhile
// (typing, sync): the matches are looked for again, and the current one stays the current one.

export interface Match {
  from: number
  to: number
}

export interface Find {
  query: string
  matches: Match[]
  at: number // the current match, -1 when there's none
}

// Exactly the text typed, ignoring case and accents. Also the same: any kind of space (French
// puts a special one before "%" or "?") and straight or curly quotes (smart typography).
// Each of these is one character for one, so the places found stay right.
const alike = (folded: string) => folded.replace(/\s/g, ' ').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')

// A line of the note, ready to be searched. `spots`: where each character is, counted from the
// line's start, then its end. Kept per line: an edit makes a new line object only for the lines
// it touches, so typing in a long note doesn't prepare it all again.
interface Line {
  text: string
  spots: Match[]
}
const lines = new WeakMap<PMNode, Line>()

function lineOf(block: PMNode): Line {
  const known = lines.get(block)
  if (known) return known
  let text = ''
  const positions: number[] = []
  block.forEach((child, offset) => {
    const piece = child.isText ? child.text! : ' ' // a line break
    for (let i = 0; i < piece.length; i++) positions.push(offset + i)
    text += piece
  })
  const { folded, from } = fold(text)
  const line = { text: alike(folded), spots: from.map((i) => ({ from: positions[i], to: positions[i] + 1 })) }
  lines.set(block, line)
  return line
}

export function findMatches(doc: PMNode, query: string): Match[] {
  const wanted = alike(fold(query).folded)
  if (!wanted.trim()) return []
  const matches: Match[] = []
  doc.descendants((block, pos) => {
    if (!block.isTextblock) return true
    const { text, spots } = lineOf(block)
    for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) {
      matches.push({ from: pos + 1 + spots[i].from, to: pos + 1 + spots[i + wanted.length - 1].to })
    }
    return false
  })
  return matches
}

// The first match from this place on; after the last one, back to the first
function firstFrom(matches: Match[], pos: number) {
  const next = matches.findIndex((match) => match.from >= pos)
  return next >= 0 ? next : matches.length ? 0 : -1
}

type Marked = Find & { set: DecorationSet }
const key = new PluginKey<Marked>('noteFind')
const OFF: Marked = { query: '', matches: [], at: -1, set: DecorationSet.empty }

function marked(doc: PMNode, query: string, matches: Match[], at: number): Marked {
  const set = DecorationSet.create(
    doc,
    matches.map(({ from, to }, i) => Decoration.inline(from, to, { class: i === at ? 'find-match find-now' : 'find-match' })),
  )
  return { query, matches, at, set }
}

type Change = { query: string; from: number } | { at: number }

export const NoteFind = Extension.create({
  name: 'noteFind',
  addProseMirrorPlugins() {
    return [
      new Plugin<Marked>({
        key,
        state: {
          init: () => OFF,
          apply: (tr, old) => {
            const change = tr.getMeta(key) as Change | undefined
            if (change && 'query' in change) {
              const matches = findMatches(tr.doc, change.query)
              return change.query ? marked(tr.doc, change.query, matches, firstFrom(matches, change.from)) : OFF
            }
            if (change) return marked(tr.doc, old.query, old.matches, change.at)
            if (!old.query || !tr.docChanged) return old
            const matches = findMatches(tr.doc, old.query)
            const current = old.matches[old.at]
            return marked(tr.doc, old.query, matches, firstFrom(matches, current ? tr.mapping.map(current.from) : 0))
          },
        },
        props: { decorations: (state) => key.getState(state)?.set },
      }),
    ]
  },
})

export const findState = (state: EditorState): Find => key.getState(state) ?? OFF

function send(editor: Editor, change: Change) {
  editor.view.dispatch(editor.state.tr.setMeta(key, change).setMeta('addToHistory', false))
}

function showCurrent(editor: Editor) {
  const { matches, at } = findState(editor.state)
  if (matches[at]) showSpot(editor, matches[at].from, '.find-now', false)
}

// Looks for the text and shows its first match from this place on ('' = no more marks)
export function findText(editor: Editor, query: string, from = 0) {
  send(editor, { query, from })
  showCurrent(editor)
}

// The next match (1) or the previous one (-1), round and round
export function stepFind(editor: Editor, step: 1 | -1) {
  const { matches, at } = findState(editor.state)
  if (!matches.length) return
  send(editor, { at: (at + step + matches.length) % matches.length })
  showCurrent(editor)
}
