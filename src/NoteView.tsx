import { useEffect, useRef, useState } from 'react'
import type { Note } from './db'
import { getScroll, setScroll } from './localState'
import NoteEditor from './NoteEditor'
import { ConflictBanner } from './ConflictCompare'
import HistoryView from './HistoryView'
import JumpToEnd from './JumpToEnd'
import { isRevealing } from './dragSections'
import { usePage } from './animations'

const SAVE_SCROLL_MS = 200

// "At the bottom" includes a little above the very end: typing at the end only scrolls far
// enough to show the cursor, which leaves the page ~21px above it (the space under the last line)
const BOTTOM_SLACK = 50 // px
const isAtBottom = (page: HTMLElement) => page.scrollHeight - page.scrollTop - page.clientHeight < BOTTOM_SLACK

// The scrollable page around the editor. Restores and remembers the scroll position.
// A conflict copy gets a banner above the page (it stays in view while scrolling), with
// "Compare" opening the comparison over the note (ConflictCompare.tsx). The toolbar's History
// button opens the note's history over it the same way (HistoryView.tsx).
function NoteView({ note, autoFocus }: { note: Note; autoFocus: boolean }) {
  const pageRef = useRef<HTMLElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  usePage(columnRef)
  const saveTimer = useRef<number | undefined>(undefined)
  const atBottom = useRef(false)
  const [history, setHistory] = useState(false)

  // The toolbar's History button
  useEffect(() => {
    const onOpen = (e: Event) => (e as CustomEvent<{ id: string }>).detail.id === note.id && setHistory(true)
    window.addEventListener('open-history', onOpen)
    return () => window.removeEventListener('open-history', onOpen)
  }, [note.id])

  // On open: go back to where we were (bottom by default).
  // Runs after the editor has put the note's text on the page.
  useEffect(() => {
    const page = pageRef.current
    if (!page) return
    const saved = getScroll(note.id)
    page.scrollTop = !saved || saved.atBottom ? page.scrollHeight : saved.top
    trackBottom(page)
  }, [note.id])

  // At the bottom of the note: stay there when the note changes size. E.g. opening the sidebar
  // makes the note narrower, its lines wrap and it gets taller, which would push the end of
  // the note out of view. (Elsewhere the browser keeps the top line in place by itself.)
  // Not while a section opens there: the page follows it, its title in view (dragSections.ts).
  useEffect(() => {
    const page = pageRef.current
    const content = page?.querySelector('.editor')
    if (!page || !content) return
    const observer = new ResizeObserver(() => {
      if (atBottom.current && !isRevealing(page)) page.scrollTop = page.scrollHeight
    })
    observer.observe(page)
    observer.observe(content)
    return () => observer.disconnect()
  }, [note.id])

  // At the bottom, the browser must not keep the top line in place itself: its own scroll
  // (when the note gets taller) can come before the size change is seen, and would end
  // "at the bottom" before the end could be brought back into view.
  function trackBottom(page: HTMLElement) {
    atBottom.current = isAtBottom(page)
    page.style.overflowAnchor = atBottom.current ? 'none' : ''
  }

  function onScroll() {
    if (pageRef.current) trackBottom(pageRef.current)
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      const page = pageRef.current
      if (!page) return
      setScroll(note.id, { top: page.scrollTop, atBottom: isAtBottom(page) })
    }, SAVE_SCROLL_MS)
  }

  return (
    <div className="note-column" ref={columnRef}>
      {note.conflictOf && <ConflictBanner note={note} />}
      <main className="page" ref={pageRef} onScroll={onScroll}>
        <NoteEditor note={note} autoFocus={autoFocus} />
      </main>
      <JumpToEnd pageRef={pageRef} noteId={note.id} />
      {history && <HistoryView note={note} onClose={() => setHistory(false)} />}
    </div>
  )
}

export default NoteView
