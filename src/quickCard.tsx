import { Fragment, StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { ChevronDown, FileText, Play, Search, StickyNote, X } from 'lucide-react'
import './index.css'
import { applyAppearance, currentZoom, loadAppearance } from './appearance'
import { blockBrowserMenu } from './browserMenu'
import CrashBoundary, { type Crash } from './CrashBoundary'
import { onFocusLost } from './focusLost'
import { searchWords, fold } from './foldText'
import { readLanguageAgain, t, useLanguage } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { startProblemLog } from './problemLog'
import type { Moment } from './quickCardSave'
import { setUpScrollbars } from './scrollbars'

// The quick card's box (PC, Ctrl+Alt+N anywhere in Windows): a page of its own in a see-through
// window (quick_card.rs), made at the first press, then kept hidden between two uses. So the text
// typed in it stays until it's saved, or until SyncR closes (never written anywhere).
// Enter: the box goes at once and the main window saves the text as a Board card, or at the end of
// the note picked in the list of places (quickCardSave.ts). It answers, and the badge says where it
// went; not saved, the text is back in the box.
// The player's "Note at 12:34…" opens the same box with that moment of the video under the text
// (mockup note-moment.html 1A + 2B): saved with it, or alone.

declare global {
  interface Window {
    openQuickCard?: (moment?: Moment | null) => void // called by Rust (open_page in quick_card.rs)
    closeQuickCard?: () => void
    quickCardSaved?: (id: string, place: string | null) => void // the main window's answer (quick_card_saved)
    quickCardNotes?: (notes: NoteName[]) => void // the notes' names (quick_card_notes)
  }
}

interface NoteName {
  id: string
  title: string
}

// What's in the box: the text, the note it goes to (null: the Board), and a moment of a video
interface Draft {
  text: string
  note: NoteName | null
  moment?: Moment | null
}

// The last place picked, where the next text starts: the note's id (null: the Board). Never its name:
// this storage isn't encrypted.
const PLACE_KEY = 'syncr.quickCardNote'

// The window at 100 %: the box's width (460, and 2 on each side: see .quick-card), and room under it
// for more lines and the list of notes
const WIDTH = 464
const HEIGHT = 400
const ANSWER_MS = 10_000 // the main window hasn't answered by then: taken as not saved

const send = (action: 'loaded' | 'notes' | 'ready' | 'close' | 'saved' | 'not-saved', more?: { width: number; height: number } | { text: string }) => {
  if (isPcApp()) invoke('quick_card', { action, ...more }).catch(console.error)
}

// Once the page is drawn (two frames), or after 100 ms: a hidden window may get no frames
function whenDrawn(then: () => void) {
  let done = false
  const once = () => {
    if (!done) then()
    done = true
  }
  requestAnimationFrame(() => requestAnimationFrame(once))
  setTimeout(once, 100)
}

function QuickCard() {
  useLanguage()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Draft>({ text: '', note: null })
  const [notes, setNotes] = useState<NoteName[]>([]) // the last changed first
  const names = useRef<NoteName[] | null>(null) // the same, for the functions below; null: not here yet
  // Sent, no answer yet: the texts by id, with their timer
  const [waiting] = useState(() => new Map<string, Draft & { timer: number }>())
  // The last one not saved. Sent again unchanged, it keeps its id: the main window may have saved
  // it after all, and that must not make two cards.
  const failed = useRef<{ id: string; text: string; moment?: Moment | null } | null>(null)

  // An empty box, on the last place picked. That note was deleted: the Board.
  const empty = useCallback((): Draft => {
    const id = read<string | null>(PLACE_KEY, null)
    if (!id) return { text: '', note: null }
    return { text: '', note: names.current ? (names.current.find((one) => one.id === id) ?? null) : { id, title: '…' } }
  }, [])

  // The box goes first, then the window: the next opening never starts on an old picture of it
  const close = useCallback(() => {
    setOpen(false)
    whenDrawn(() => send('close'))
  }, [])

  // place: where it went, in the badge's words; null = not saved
  const answered = useCallback((id: string, place: string | null) => {
    const sent = waiting.get(id)
    if (sent) {
      window.clearTimeout(sent.timer)
      waiting.delete(id)
    }
    if (place !== null) {
      // Saved after all, when it was already back in the box: out of it, unless it was changed
      const late = failed.current
      if (!sent && late?.id === id) setDraft((now) => (now.text.trim() === late.text && now.moment?.url === late.moment?.url ? empty() : now))
      if (late?.id === id) failed.current = null
      if (sent || late?.id === id) send('saved', { text: place })
    } else if (sent) {
      failed.current = { id, text: sent.text, moment: sent.moment }
      // Above what was typed since, which keeps its place. Two moments: the box shows the newest,
      // the other one goes in the text.
      setDraft((now) => {
        if (!now.text.trim() && !now.moment) return { text: sent.text, note: sent.note, moment: sent.moment }
        const other = now.moment && sent.moment ? sent.moment.url : ''
        return { ...now, moment: now.moment ?? sent.moment, text: [sent.text, other, now.text].filter(Boolean).join('\n') }
      })
      send('not-saved', { text: t('Not saved: still in the box') })
    }
  }, [waiting, empty])

  const save = () => {
    const card = draft.text.trim()
    const { moment } = draft
    if (!card && !moment) return
    const again = failed.current?.text === card && failed.current.moment?.url === moment?.url
    const id = again ? failed.current!.id : crypto.randomUUID()
    waiting.set(id, { text: card, note: draft.note, moment, timer: window.setTimeout(() => answered(id, null), ANSWER_MS) })
    setDraft(empty())
    close()
    invoke('quick_card_save', { id, text: card, note: draft.note?.id ?? null, moment: moment ?? null }).catch((error) => {
      console.error('Quick card not sent', error)
      answered(id, null)
    })
  }

  // The look and language are read again each time: they may have changed since the last one
  useEffect(() => {
    window.openQuickCard = (moment) => {
      applyAppearance(loadAppearance())
      readLanguageAgain()
      // What was typed is still there, with its moment. A moment alone goes with its box, unless it
      // couldn't be saved.
      setDraft((now) => {
        const notSaved = !!now.moment && now.moment.url === failed.current?.moment?.url
        const draft = now.text.trim() || notSaved ? now : empty()
        return moment ? { ...draft, moment } : draft
      })
      setOpen(true)
      send('notes')
      whenDrawn(() => send('ready', { width: WIDTH * currentZoom(), height: HEIGHT * currentZoom() }))
    }
    window.closeQuickCard = close
    window.quickCardSaved = answered
    window.quickCardNotes = (found) => {
      names.current = found
      setNotes(found)
      // The note picked before: its name now, or the Board if it was deleted
      setDraft((now) => (now.note ? { ...now, note: found.find((one) => one.id === now.note!.id) ?? null } : now))
    }
    send('loaded')
    return () => {
      window.openQuickCard = undefined
      window.closeQuickCard = undefined
      window.quickCardSaved = undefined
      window.quickCardNotes = undefined
    }
  }, [close, answered, empty])

  return open ? <Box draft={draft} setDraft={setDraft} notes={notes} save={save} close={close} /> : null
}

function Box(props: { draft: Draft; setDraft: (draft: Draft) => void; notes: NoteName[]; save: () => void; close: () => void }) {
  const { draft, setDraft, notes, save, close } = props
  const [listing, setListing] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)

  // Ready to type, after what was left in it. Another window taking the focus closes it (not
  // before it had the focus: Windows gives it a moment after the window shows), and so does a
  // click around it: the window is bigger than the box.
  useEffect(() => {
    const end = field.current?.value.length ?? 0
    field.current?.focus()
    field.current?.setSelectionRange(end, end)
    let had = document.hasFocus()
    const onFocus = () => {
      had = true
      field.current?.focus()
    }
    const onPress = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close()
    addEventListener('focus', onFocus)
    const stopWatching = onFocusLost(() => had && close())
    addEventListener('pointerdown', onPress)
    return () => {
      removeEventListener('focus', onFocus)
      stopWatching()
      removeEventListener('pointerdown', onPress)
    }
  }, [close])

  // Back in the text, its cursor where it was
  const closeList = () => {
    setListing(false)
    field.current?.focus()
  }

  const PlaceIcon = draft.note ? FileText : StickyNote
  const place = draft.note?.title ?? t('Board')
  return (
    <div
      ref={box}
      className="quick-card"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') close()
        else if (e.key === 'Enter' && !e.shiftKey) save()
        else if (e.key === 'Tab') setListing(!e.shiftKey)
        else return
        e.preventDefault()
      }}
      // A click beside the text keeps the cursor in it, and closes the list
      onMouseDown={(e) => {
        const target = e.target as HTMLElement
        if (!target.closest('textarea, input')) e.preventDefault()
        if (listing && !target.closest('.quick-card-list, .quick-card-place')) closeList()
      }}
    >
      <div className="quick-card-line">
        <button
          className={listing ? 'quick-card-place open' : 'quick-card-place'}
          tabIndex={-1}
          title={draft.note ? place : t('Where it goes (Tab)')}
          aria-haspopup="listbox"
          aria-expanded={listing}
          onClick={() => (listing ? closeList() : setListing(true))}
        >
          <PlaceIcon size={15} />
          <span>{place}</span>
          <ChevronDown size={13} />
        </button>
        <textarea
          ref={field}
          rows={1}
          value={draft.text}
          placeholder={draft.moment ? t('Your words (optional)') : draft.note ? t('Text to add') : t('New card')}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
      </div>
      {draft.moment && (
        <div className="quick-card-moment">
          <Play size={14} />
          <span title={draft.moment.title}>{draft.moment.title}</span>
          <span className="quick-card-time">{draft.moment.at}</span>
          <button tabIndex={-1} title={t('Without the video')} aria-label={t('Without the video')} onClick={() => setDraft({ ...draft, moment: null })}>
            <X size={14} />
          </button>
        </div>
      )}
      {listing && (
        <PlaceList
          notes={notes}
          onPick={(note) => {
            write(PLACE_KEY, note?.id ?? null)
            setDraft({ ...draft, note })
            closeList()
          }}
          onClose={closeList}
        />
      )}
    </div>
  )
}

const LAST_CHANGED = 4 // notes shown before anything is typed
const MAX_FOUND = 30

// The places: the Board, then the last changed notes; typing finds any note by its name
function PlaceList({ notes, onPick, onClose }: { notes: NoteName[]; onPick: (note: NoteName | null) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const words = searchWords(query)
  const places: (NoteName | null)[] = words.length
    ? notes.filter(({ title }) => words.every((word) => fold(title).folded.includes(word))).slice(0, MAX_FOUND)
    : [null, ...notes.slice(0, LAST_CHANGED)]
  const at = Math.min(picked, places.length - 1)

  // Braces: newer Chromiums return a promise from it, and an effect may only return a clean-up
  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
  }, [at, query])

  return (
    <div
      className="slash-menu quick-card-list"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        e.stopPropagation() // the box's own keys
        if (e.key === 'ArrowDown') setPicked((at + 1) % (places.length || 1))
        else if (e.key === 'ArrowUp') setPicked((at + places.length - 1) % (places.length || 1))
        else if (e.key === 'Escape' || e.key === 'Tab') onClose()
        else if (e.key !== 'Enter') return
        else if (places.length) onPick(places[at])
        e.preventDefault()
      }}
    >
      <div className="game-search-bar">
        <Search size={15} />
        <input
          autoFocus
          value={query}
          placeholder={t('Search notes')}
          onChange={(e) => {
            setQuery(e.target.value)
            setPicked(0)
          }}
        />
      </div>
      <div ref={list} className="quick-card-places" role="listbox">
        {places.map((note, i) => {
          const Icon = note ? FileText : StickyNote
          return (
            <Fragment key={note?.id ?? 'board'}>
              <button
                className={i === at ? 'selected' : undefined}
                role="option"
                aria-selected={i === at}
                tabIndex={-1}
                // Not onMouseEnter: the list may open right under a mouse that isn't moving
                onMouseMove={() => i !== at && setPicked(i)}
                onClick={() => onPick(note)}
              >
                <Icon size={15} />
                <span title={note?.title}>{note?.title ?? t('Board')}</span>
              </button>
              {!note && places.length > 1 && <div className="context-menu-divider" />}
            </Fragment>
          )
        })}
        {!places.length && <p>{t('No notes found')}</p>}
      </div>
    </div>
  )
}

// The box crashed: its window goes, and the next shortcut opens a fresh one. Made at once, to be
// ready, but not right after the last one: crashing each time, it would go on without end.
const READY_MS = 5000

function Crashed({ ranFor, retry }: Crash) {
  useEffect(() => {
    send('close')
    if (ranFor > READY_MS) return retry()
    window.openQuickCard = retry // it says "loaded" once there, and is asked to open again
    return () => {
      window.openQuickCard = undefined
    }
  }, [ranFor, retry])
  return null
}

startProblemLog()
applyAppearance(loadAppearance())
setUpScrollbars()
blockBrowserMenu()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CrashBoundary fallback={(crash) => <Crashed {...crash} />}>
      <QuickCard />
    </CrashBoundary>
  </StrictMode>,
)
