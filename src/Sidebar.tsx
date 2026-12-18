import { useLiveQuery } from 'dexie-react-hooks'
import { decimal, t } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { useListItems, useSlideIn } from './animations'
import { Fan, RefreshCw, Search, Settings, TriangleAlert, X } from 'lucide-react'
import { SpecialIcon } from './tabIcons'
import { CountBadge } from './CountBadge'
import { useGmailAccounts } from './gmail'
import { useMissed } from './mailAlerts'
import { MAIL_TAB } from './mailbox'
import { useVideoFeed, VIDEO_TAB } from './video'
import Spinner from './Spinner'
import { db, noteTitle, type Note } from './db'
import { REMINDERS_TAB } from './reminders'
import { GAMES_TAB } from './games'
import { checkForUpdates } from './UpdateBanner'
import { searchNotes, type Snippet } from './noteSearch'
import { dayTime } from './dates'
import { isPcApp } from './platform'
import { TabLines, useTabLines } from './tabLines'
import { PURIFIER_TAB } from './airPurifier'
import { useLive } from './purifierLive'

interface Props {
  peek: boolean // opened by hovering ☰ (App.tsx): over the note, closes when the mouse leaves
  onHover: (over: boolean) => void
  activeId: string | null
  onOpen: (id: string) => void
  onClose: () => void
  onMenu: (id: string, x: number, y: number) => void
  onSettings: () => void
  onGames: (() => void) | null // null: Games turned off (modules.ts)
  onReminders: () => void
  onMail: (() => void) | null // null: Mail turned off
  onVideo: (() => void) | null // null: no Video tab (turned off, or not allowed: video.ts)
  onPurifier: (() => void) | null // null: no Air purifier page (off, or not the phone: airPurifier.ts)
  query: string // search across all notes; kept in App so it survives closing the sidebar
  onQuery: (query: string) => void
  focusSearch: boolean // Ctrl+Shift+F (App.tsx): the box should get the cursor
  onSearchFocused: () => void
}

// A last edit is never ahead, except from a device whose clock runs fast: then its date, not "Tomorrow"
const formatDate = (time: number) => dayTime(time, true)

// A search snippet with the matched words in bold
function SnippetText({ parts }: { parts: Snippet }) {
  return parts.map((part, i) => (part.match ? <strong key={i}>{part.text}</strong> : part.text))
}

// The text under the title. When the title is the first line, the preview starts after it.
function notePreview(note: Note) {
  const lines = note.text.split('\n').filter((line) => line.trim() !== '')
  if (!note.title) lines.shift()
  return lines.join(' ').slice(0, 300)
}

// The note list. Pushes the note aside; on narrow screens it slides over it
// instead, and the dark backdrop (only shown there) closes it.
function Sidebar({ peek, onHover, activeId, onOpen, onClose, onMenu, onSettings, onGames, onReminders, onMail, onVideo, onPurifier, query, onQuery, focusSearch, onSearchFocused }: Props) {
  const slideIn = useSlideIn()
  const accounts = useGmailAccounts()
  const missed = useMissed()
  const newVideos = useVideoFeed()?.newCount ?? 0
  const [checking, setChecking] = useState(false)
  // Re-runs automatically whenever the notes change.
  const notes = useLiveQuery(() => db.notes.orderBy('updatedAt').reverse().toArray(), [])

  // While searching, only the matching notes, each with the text around the match
  const results = notes && query.trim() ? searchNotes(notes, query) : null
  const searchInput = useRef<HTMLInputElement>(null)
  // New and deleted notes grow in and shrink out; not while the search changes the list
  const listRef = useRef<HTMLUListElement>(null)
  useListItems(listRef, query.trim(), true)
  // The selected item's mark and the faint one under the mouse slide (tabLines.tsx): one set for
  // Games / Reminders / Mail / Video / Air purifier, one for the notes
  const specialsRef = useRef<HTMLDivElement>(null)
  const specialIds = [GAMES_TAB, REMINDERS_TAB, MAIL_TAB, VIDEO_TAB, PURIFIER_TAB]
  const specialMarks = useTabLines(specialsRef, activeId && specialIds.includes(activeId) ? activeId : null, 'mark')
  const noteMarks = useTabLines(listRef, activeId && !specialIds.includes(activeId) ? activeId : null, 'mark')
  // One of Games / Reminders / Mail / Video: its classes, the marks' props
  const special = (id: string) => ({
    ...specialMarks.tabProps(id),
    className: 'sidebar-games' + (activeId === id ? ' active' : '') + (specialMarks.hovered === id ? ' hovered' : ''),
  })
  useEffect(() => {
    if (!focusSearch) return
    searchInput.current?.select()
    onSearchFocused()
  }, [focusSearch, onSearchFocused])

  return (
    <>
      <div className={'backdrop' + slideIn} onClick={onClose} />
      <aside
        className={'sidebar' + slideIn + (peek ? ' peek' : '')}
        onPointerEnter={(e) => e.pointerType === 'mouse' && onHover(true)}
        onPointerLeave={() => onHover(false)}
      >
        <div className="sidebar-specials" ref={specialsRef} onPointerLeave={specialMarks.onRowLeave}>
          {onGames && (
            <button {...special(GAMES_TAB)} onClick={onGames}>
              <TabLines mark />
              <SpecialIcon kind="games" size={15} /> {t('Games')}
            </button>
          )}
          <button {...special(REMINDERS_TAB)} onClick={onReminders}>
            <TabLines mark />
            <SpecialIcon kind="reminders" size={15} /> {t('Reminders')}
          </button>
          {/* PC only (the phone has the Gmail app), once a Gmail account is added. The count:
              emails whose pop-up left them unread ("missed") */}
          {(isPcApp() || import.meta.env.DEV) && accounts.length > 0 && onMail && (
            <button {...special(MAIL_TAB)} onClick={onMail}>
              <TabLines mark />
              <SpecialIcon kind="mail" size={15} /> {t('Mail')}
              <CountBadge pill count={missed.length} title={t('Missed emails')} />
            </button>
          )}
          {onVideo && (
            <button {...special(VIDEO_TAB)} onClick={onVideo}>
              <TabLines mark />
              <SpecialIcon kind="video" size={15} /> {t('Video')}
              <CountBadge pill count={newVideos} title={t('New videos')} />
            </button>
          )}
          {onPurifier && (
            <button {...special(PURIFIER_TAB)} onClick={onPurifier}>
              <TabLines mark />
              <Fan size={15} className="special-icon" /> {t('Air purifier')}
              <PurifierValue />
            </button>
          )}
        </div>
        <div className="game-search-bar sidebar-search">
          <Search size={15} />
          <input
            ref={searchInput}
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && onQuery('')}
            placeholder={t('Search notes')}
            spellCheck={false}
          />
          {query && (
            <button className="game-search-clear" onClick={() => onQuery('')} title={t('Clear')}>
              <X size={15} />
            </button>
          )}
        </div>
        {results?.length === 0 && <p className="sidebar-no-results">{t('No notes found')}</p>}
        <ul className="note-list" ref={listRef} onPointerLeave={noteMarks.onRowLeave}>
          {(results ?? notes?.map((note) => ({ note, snippet: null })))?.map(({ note, snippet }) => {
            const preview = snippet ? snippet.map((part) => part.text).join('') : notePreview(note)
            return (
              <li key={note.id} data-item={note.id}>
                <button
                  {...noteMarks.tabProps(note.id)}
                  className={(note.id === activeId ? 'active' : '') + (noteMarks.hovered === note.id ? ' hovered' : '')}
                  onClick={() => onOpen(note.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    onMenu(note.id, e.clientX, e.clientY)
                  }}
                >
                  <TabLines mark />
                  <span className="note-date">{formatDate(note.updatedAt)}</span>
                  <span className="note-title" title={noteTitle(note)}>
                    {/* A conflict copy made by sync: open it to compare it with the original */}
                    {note.conflictOf && <TriangleAlert size={13} className="conflict-mark" aria-label={t('Conflict copy')} />}
                    {noteTitle(note)}
                  </span>
                  <span className="note-preview" title={preview}>
                    {snippet ? <SnippetText parts={snippet} /> : preview}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        <div className="sidebar-footer">
          <button className="footer-button" onClick={onSettings}>
            <Settings size={15} /> {t('Settings')}
          </button>
          {/* Check for updates: the result shows in the bar at the top; the loading ring while checking */}
          <button
            className="footer-icon"
            onClick={async () => {
              if (checking) return
              setChecking(true)
              await checkForUpdates()
              setChecking(false)
            }}
            title={t('Check for updates')}
            aria-label={t('Check for updates')}
          >
            {checking ? <Spinner label={t('Checking for updates')} /> : <RefreshCw size={15} />}
          </button>
        </div>
      </aside>
    </>
  )
}

export default Sidebar

// The air purifier's last PM2.5 number, colored like its ring (gray while it's off)
function PurifierValue() {
  const status = useLive().status
  if (status?.pm25 == null) return null
  const level = status.on && status.airLevel ? ` level-${status.airLevel}` : ''
  return <span className={`sidebar-purifier-value${level}`}>{decimal(status.pm25, 0)}</span>
}
