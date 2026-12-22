import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { useEditorState, type Editor } from '@tiptap/react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { useBack } from './backStack'
import { findState, findText, stepFind } from './noteFind'

// Find in the open note: the row under the toolbar, only while used (Ctrl+F, or the "⋯" list on a
// phone; NoteEditor opens and closes it). Enter = next match, Shift+Enter = previous.

export interface FindStart {
  query: string // the selected text, or what was already in the box
  from: number // where in the note to look first
}

function FindRow({ editor, start, onClose }: { editor: Editor; start: FindStart; onClose: () => void }) {
  const [query, setQuery] = useState(start.query)
  // Typing always looks from here on, so one more letter doesn't skip a match; ↑ and ↓ move it
  const from = useRef(start.from)
  const row = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { count, at } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { matches, at } = findState(editor.state)
      return { count: matches.length, at }
    },
  })
  useBack(onClose)

  // The row moves the text down by its height. At the end of the note, the end stays in view
  // (overflowAnchor: NoteView's trackBottom).
  useLayoutEffect(() => {
    const page = row.current?.closest<HTMLElement>('.page')
    if (page?.style.overflowAnchor === 'none') page.scrollTop = page.scrollHeight
  }, [])

  // Opened, or Ctrl+F again: the cursor in the box, its text selected
  useEffect(() => {
    if (start.query !== findState(editor.state).query) {
      setQuery(start.query)
      from.current = start.from
      findText(editor, start.query, start.from)
    }
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [editor, start])

  function type(text: string) {
    setQuery(text)
    findText(editor, text, from.current)
  }

  function step(by: 1 | -1) {
    stepFind(editor, by)
    const { matches, at } = findState(editor.state)
    if (matches[at]) from.current = matches[at].from
  }

  return (
    <div className="note-find" ref={row}>
      <div className="game-search-bar">
        <Search size={15} />
        <input
          ref={input}
          value={query}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
            e.preventDefault()
            step(e.shiftKey ? -1 : 1)
          }}
          placeholder={t('Find in this note…')}
          aria-label={t('Find in the note')}
          enterKeyHint="next" // i18n-ok
          autoComplete="off"
          spellCheck={false}
        />
        <span className={count ? 'note-find-count' : 'note-find-count none'} role="status">
          {query.trim() && (count ? `${at + 1} / ${count}` : t('No match'))}
        </span>
        <FindButton title={t('Previous match (Shift+Enter)')} disabled={!count} onClick={() => step(-1)}>
          <ChevronUp size={16} />
        </FindButton>
        <FindButton title={t('Next match (Enter)')} disabled={!count} onClick={() => step(1)}>
          <ChevronDown size={16} />
        </FindButton>
        <FindButton title={t('Close (Esc)')} onClick={onClose}>
          <X size={15} />
        </FindButton>
      </div>
    </div>
  )
}

function FindButton(props: { title: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onMouseDown={(e) => e.preventDefault()} // the cursor (and the phone keyboard) stays in the box
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

export default FindRow
