import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t, useLanguage } from './i18n'
import { BellPlus, ChevronLeft, ChevronRight, Fan, Menu, Pencil, Pin, PinOff, Plus, Settings, Trash2, X } from 'lucide-react'
import { SpecialIcon } from './tabIcons'
import { CountBadge } from './CountBadge'
import { useLiveQuery } from 'dexie-react-hooks'
import ContextMenu from './ContextMenu'
import CrashBoundary, { type Crash } from './CrashBoundary'
import { CrashPage, CrashPanel, CrashWindow, type CrashPart } from './CrashMessage'
import { createNote, db, deleteNote, noteTitle, renameNote } from './db'
import Dialog, { type DialogRequest } from './Dialog'
import { forgetScroll, read, useLocalState, write } from './localState'
import { onFollowLink } from './noteLinks'
import { onAppMessage } from './appMessage'
import NoteView from './NoteView'
import ImageViewer from './ImageViewer'
import ReminderAlerts from './ReminderAlerts'
import Sidebar from './Sidebar'
import Board from './Board'
import { usePanelSwipe } from './edgeSwipe'
import { useBack } from './backStack'
import { isNarrowScreen, isTouchScreen, onePanelOnly, onPhoneFolded, useOnePanel } from './useNarrow'
import { setPendingSearch } from './noteSearch'
import SettingsDialog from './SettingsDialog'
import { listenOpenSettings, openSettings, type SettingsStart } from './openSettings'
import { onShortcut, shortcutText } from './shortcuts'
import { KEYBOARD_BAR } from './phoneKeyboard'
import TabBar, { type Tab } from './TabBar'
import GamesView from './GamesView'
import RemindersView from './RemindersView'
import RemindWindow from './RemindWindow'
import { remindNote } from './remindMe'
import PurifierView from './PurifierView'
import { PURIFIER_TAB, usePurifierPage } from './airPurifier'
import { REMINDERS_TAB } from './reminders'
import { GAMES_TAB, startGameChecks } from './games'
import { MAIL_TAB } from './mailbox'
import { startVideoChecks, useVideoEnabled, useVideoFeed, VIDEO_TAB } from './video'
import VideoView from './VideoView'
import { startLinkShortcut } from './videoPaste'
import { useModuleOn } from './modules'
import { listenMouseBatteryOpen } from './mouseBattery'
import { listenVirusTotalOpen } from './virustotal'
import { listenAirPurifierOpen } from './purifierStrip'
import { onTileOpen, type TileTarget } from './purifierTile'
import { listenHardwareOpen } from './hardware'
import { listenPerformanceOverlayOpen } from './performanceOverlay'
import { listenSpotifyOpen } from './spotify'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useMissed } from './mailAlerts'
import MailView from './MailView'
import { startCalendarChecks } from './calendarEvents'
import { startNoteHistory } from './noteHistory'
import UpdateButton from './UpdateButton'
import WhatsNew, { UpdatedChip } from './WhatsNew'
import HelperUpdateButton from './HelperUpdateButton'
import SyncButton from './SyncButton'
import PhoneButton from './PhoneButton'
import PurifierButton from './PurifierButton'
import WindowControls from './WindowControls'
import { usePage } from './animations'
import { isPcApp } from './platform'

// A phone started folded shows the note: the panels may have been left open beside it, unfolded.
// Both left open (an older version allowed it unfolded): only the notes list stays.
function tidyPanels() {
  const folded = isNarrowScreen() && isTouchScreen()
  if (folded) write('syncr.sidebarOpen', false)
  if (folded || (onePanelOnly() && read('syncr.sidebarOpen', false))) write('syncr.boardOpen', false)
}
tidyPanels()

// Tabs that show a page instead of a note (their ids never look like a note id)
const isPageTab = (id: string) => id === GAMES_TAB || id === REMINDERS_TAB || id === MAIL_TAB || id === VIDEO_TAB || id === PURIFIER_TAB

// A tab's page, for its crash message
const PAGE_PARTS: Record<string, CrashPart> = {
  [GAMES_TAB]: 'games',
  [REMINDERS_TAB]: 'reminders',
  [MAIL_TAB]: 'mail',
  [VIDEO_TAB]: 'video',
  [PURIFIER_TAB]: 'purifier',
}

const windowCrash = (crash: Crash) => <CrashWindow crash={crash} part="window" />

function App() {
  useLanguage()
  // Mail, Video and Games: turned off in Settings = no tab, no background work (modules.ts).
  // Video also needs the Worker's yes.
  const videoAllowed = useVideoEnabled()
  const videoModule = useModuleOn('video')
  const videoOn = videoAllowed && videoModule
  const mailOn = useModuleOn('mail')
  const gamesOn = useModuleOn('games')
  const purifierOn = usePurifierPage()
  useEffect(() => (videoOn ? startVideoChecks() : undefined), [videoOn])
  // Ctrl+Alt+Shift+V opens a copied video link (videoPaste.ts)
  useEffect(() => (videoOn ? startLinkShortcut() : undefined), [videoOn])
  // Remembered after a restart (per device)
  const [openTabs, setOpenTabs] = useLocalState<string[]>('syncr.tabs', [])
  const [activeId, setActiveId] = useLocalState<string | null>('syncr.activeTab', null)
  // Pinned tabs (any tab, notes too): first in the row, in the order they were pinned (TabBar.tsx)
  const [pinned, setPinned] = useLocalState<string[]>('syncr.pinnedTabs', [])
  // The notes sidebar and the Board start open on a new PC, so new users see that they exist
  // (on a phone they would cover the note: closed there; unfolded, only the sidebar)
  const [sidebarOpen, setSidebarOpen] = useLocalState('syncr.sidebarOpen', !isNarrowScreen())
  const [boardOpen, setBoardOpen] = useLocalState('syncr.boardOpen', !onePanelOnly())
  const bodyRef = useRef<HTMLDivElement>(null)
  // Search across all notes (Sidebar.tsx): kept while the sidebar closes, not after a restart
  const [searchQuery, setSearchQuery] = useState('')
  const [focusSearch, setFocusSearch] = useState(false)
  usePanelSwipe(bodyRef, boardOpen, sidebarOpen, setBoardOpen, setSidebarOpen)
  // Phone, folded or not: Back hides the notes menu or the Board (backStack.ts). Not on the PC,
  // where they're docked beside the note (user, 2026-11-23)
  const onePanel = useOnePanel()
  useBack(() => setSidebarOpen(false), sidebarOpen && onePanel)
  useBack(() => setBoardOpen(false), boardOpen && onePanel)
  // Folding the phone: back to the note, a panel would cover it (user, 2026-12-22)
  useEffect(
    () =>
      onPhoneFolded(() => {
        setSidebarOpen(false)
        setBoardOpen(false)
      }),
    [setBoardOpen, setSidebarOpen],
  )

  // Games: release day check and daily refresh from IGDB (games.ts)
  useEffect(() => (gamesOn ? startGameChecks() : undefined), [gamesOn])

  // Google Calendar: events kept fresh in the background, for their alerts (calendarEvents.ts)
  useEffect(startCalendarChecks, [])

  // Note history: snapshots of notes at the moments that matter (noteHistory.ts)
  useEffect(startNoteHistory, [])

  // A conflict was resolved (ConflictCompare.tsx): show the note that was kept, close the copy
  useEffect(() => {
    const onOpenNote = (e: Event) => {
      const { id, close } = (e as CustomEvent<{ id: string; close?: string }>).detail
      setOpenTabs((tabs) => {
        const kept = tabs.filter((tab) => tab !== close)
        return kept.includes(id) ? kept : [...kept, id]
      })
      setActiveId(id)
      if (close) forgetScroll(close)
    }
    window.addEventListener('open-note', onOpenNote)
    return () => window.removeEventListener('open-note', onOpenNote)
  }, [setOpenTabs, setActiveId])

  // Ctrl+Shift+F (or the keys chosen in Settings → Shortcuts, like the two below): open the
  // sidebar with the cursor in its search box
  useEffect(
    () =>
      onShortcut('search', () => {
        if (onePanelOnly()) setBoardOpen(false)
        setSidebarOpen(true)
        setFocusSearch(true)
      }),
    [setBoardOpen, setSidebarOpen],
  )

  // Ctrl+, (PC): open Settings from anywhere. Ctrl+/: Settings on its Shortcuts page
  useEffect(() => {
    if (!(isPcApp() || import.meta.env.DEV)) return
    const stops = [onShortcut('settings', () => setSettingsOpen(true)), onShortcut('shortcuts', () => openSettings('shortcuts'))]
    return () => stops.forEach((stop) => stop())
  }, [])

  // "Pin" in the toolbar: show the Board so the new card is visible
  useEffect(() => {
    const open = () => {
      if (onePanelOnly()) setSidebarOpen(false)
      setBoardOpen(true)
    }
    window.addEventListener('open-board', open)
    return () => window.removeEventListener('open-board', open)
  }, [setBoardOpen, setSidebarOpen])
  // Only a brand-new note gets the cursor automatically, until another tab is opened
  const [newNoteId, setNewNoteId] = useState<string | null>(null)
  if (newNoteId && newNoteId !== activeId) setNewNoteId(null)
  // tab: right-clicked in the tab row (Pin, Close…), not in the notes list
  const [menu, setMenu] = useState<{ noteId: string; x: number; y: number; tab?: boolean } | null>(null)
  const [dialog, setDialog] = useState<DialogRequest | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Right-click on an empty spot of the top bar (PC): Settings
  const [barMenu, setBarMenu] = useState<{ x: number; y: number } | null>(null)
  // A module's ⚙️, a click on the mouse battery's taskbar strip, or "Hardware settings…" in the
  // Hardware widget's menu opens Settings on that section (a new key starts it there again when
  // Settings was already open)
  const [settingsStart, setSettingsStart] = useState<{ start?: SettingsStart; key: number }>({ key: 0 })

  // PC, mouse: the sidebar opens over the note ("peek") when the mouse rests on ☰ (0.12 s, once it
  // slows down: a fast pass on the way to the tabs doesn't open it) or touches the window's left
  // edge (0.06 s, a thin strip under the top bar). It closes 0.3 s after the mouse left ☰, the edge
  // and the panel (not while one of its menus or windows is up). Nothing opens while a mouse
  // button is held (dragging, selecting). A click on ☰ pins it as usual (it then pushes the note).
  const [sidebarPeek, setSidebarPeek] = useState(false)
  const [overSidebar, setOverSidebar] = useState(false)
  const peekTimer = useRef<number>(undefined)
  const menuMove = useRef<{ x: number; y: number; t: number } | null>(null)
  const busy = !!menu || !!dialog || settingsOpen
  useEffect(() => {
    if (sidebarOpen || !sidebarPeek || overSidebar || busy) return
    const timer = setTimeout(() => setSidebarPeek(false), 300)
    return () => clearTimeout(timer)
  }, [sidebarOpen, overSidebar, sidebarPeek, busy])
  // Pinned (or a note picked): the peek is over. The mouse counts as gone, else the panel would
  // open again under it (a removed panel never tells that the mouse left).
  function endPeek() {
    clearTimeout(peekTimer.current)
    setSidebarPeek(false)
    setOverSidebar(false)
  }
  useEffect(() => {
    if (sidebarOpen) endPeek()
  }, [sidebarOpen])
  // openAfter: ms before it opens (☰, the edge); none for the panel itself (already open)
  function hoverSidebar(over: boolean, openAfter?: number) {
    clearTimeout(peekTimer.current)
    if (over && (sidebarOpen || isNarrowScreen())) return
    setOverSidebar(over)
    if (over && openAfter !== undefined) peekTimer.current = window.setTimeout(() => setSidebarPeek(true), openAfter)
  }
  function hoverStart(e: React.PointerEvent, openAfter: number) {
    if (e.pointerType !== 'mouse' || e.buttons) return
    menuMove.current = null
    hoverSidebar(true, openAfter)
  }
  // On ☰: while the mouse still moves fast, it's passing through: wait until it slows down
  function moveOnMenu(e: React.PointerEvent) {
    if (e.pointerType !== 'mouse' || e.buttons || sidebarOpen || sidebarPeek) return
    const before = menuMove.current
    menuMove.current = { x: e.clientX, y: e.clientY, t: e.timeStamp }
    if (!before) return
    const speed = Math.hypot(e.clientX - before.x, e.clientY - before.y) / Math.max(1, e.timeStamp - before.t)
    if (speed > 0.5) hoverSidebar(true, 120)
  }

  useEffect(() => {
    const openOn = (start: SettingsStart) => {
      setSettingsStart((before) => ({ start, key: before.key + 1 }))
      setSettingsOpen(true)
    }
    const stops = [
      listenOpenSettings(openOn),
      listenMouseBatteryOpen(() => openOn('mouse-battery')),
      listenAirPurifierOpen(() => openOn('air-purifier')),
      listenHardwareOpen(() => openOn('hardware')),
      listenPerformanceOverlayOpen(() => openOn('performance-overlay')),
      listenSpotifyOpen(() => openOn('spotify')),
      listenVirusTotalOpen(() => openOn('virustotal')),
    ]
    return () => stops.forEach((stop) => stop())
  }, [])

  // `ids` lets us check the result matches the current tabs (it can lag one render behind)
  const tabsResult = useLiveQuery(
    async () => ({ ids: openTabs, notes: await db.notes.bulkGet(openTabs) }),
    [openTabs],
  )
  // The tabs that exist: notes found in the database, and the Games, Reminders, Mail, Video and Air purifier tabs
  const openTabsList: Tab[] = (tabsResult?.ids ?? []).flatMap((id, i): Tab[] => {
    if (id === GAMES_TAB) return gamesOn ? [{ id, title: t('Games'), icon: <SpecialIcon kind="games" size={14} className="tab-icon" /> }] : []
    if (id === REMINDERS_TAB) return [{ id, title: t('Reminders'), icon: <SpecialIcon kind="reminders" size={14} className="tab-icon" /> }]
    if (id === MAIL_TAB) return mailOn ? [{ id, title: t('Mail'), icon: <MailTabIcon /> }] : []
    if (id === VIDEO_TAB) return videoOn ? [{ id, title: t('Video'), icon: <VideoTabIcon /> }] : []
    if (id === PURIFIER_TAB) return purifierOn ? [{ id, title: t('Air purifier'), icon: <Fan size={14} className="tab-icon" /> }] : []
    const note = tabsResult?.notes[i]
    return note ? [{ id, title: noteTitle(note) }] : []
  })
  // As shown: the pinned ones first (in pinned order), then the others
  const tabs: Tab[] = [
    ...pinned.flatMap((id) => openTabsList.filter((tab) => tab.id === id).map((tab) => ({ ...tab, pinned: true }))),
    ...openTabsList.filter((tab) => !pinned.includes(tab.id)),
  ]
  // The note of the tab picked. It's read a moment later: until then what was on screen stays
  // (shownId), neither drawn anew nor replaced by the empty page for an instant.
  const activeRead = useLiveQuery(
    async () => ({ id: activeId, note: activeId && !isPageTab(activeId) ? await db.notes.get(activeId) : undefined }),
    [activeId],
  )
  const noteRead = !activeId || isPageTab(activeId) || activeRead?.id === activeId
  const [lastShownId, setLastShownId] = useState(activeId)
  if (noteRead && lastShownId !== activeId) setLastShownId(activeId)
  const shownId = noteRead ? activeId : lastShownId

  // Close tabs whose note no longer exists (e.g. deleted on the other device), and the tab of a
  // module turned off (Video: also when the Worker turned it off)
  useEffect(() => {
    if (!tabsResult || tabsResult.ids !== openTabs) return
    const missing = openTabs.filter((id, i) => !tabAllowed(id) || (!isPageTab(id) && !tabsResult.notes[i]))
    if (missing.length === 0) return
    missing.forEach(forgetScroll)
    const remaining = openTabs.filter((id) => !missing.includes(id))
    setOpenTabs(remaining)
    if (activeId && missing.includes(activeId)) setActiveId(remaining.at(-1) ?? null)
  }, [tabsResult, openTabs, activeId, videoOn, mailOn, gamesOn, purifierOn, setOpenTabs, setActiveId])

  // A pinned tab that was closed some other way (its note deleted…) is no longer pinned
  useEffect(() => {
    if (pinned.some((id) => !openTabs.includes(id))) setPinned(pinned.filter((id) => openTabs.includes(id)))
  }, [pinned, openTabs, setPinned])

  // Clicking a link to a note (noteLinks.ts) opens it here
  useEffect(() => {
    onFollowLink(openNote)
  })

  // Short messages from code outside React (appMessage.ts: a deleted link target, image errors)
  useEffect(
    () => onAppMessage((title, message) => setDialog({ title, message, confirmLabel: 'OK', noCancel: true, onConfirm: () => {} })),
    [],
  )

  // The link shortcut has something to show (videoPaste.ts): the window comes up on the Video tab
  useEffect(() => {
    const onShow = () => {
      openNote(VIDEO_TAB)
      if (isPcApp()) {
        const main = getCurrentWindow()
        void main.unminimize().then(() => main.show()).then(() => main.setFocus())
      }
    }
    window.addEventListener('show-video-tab', onShow)
    return () => window.removeEventListener('show-video-tab', onShow)
  })

  // A quick settings tile opened the app (purifierTile.ts): the purifier's page, or Settings → Air
  // purifier (also when the page is off); "Send to PC": Settings → PC
  const openFromTile = useRef<(to: TileTarget) => void>(() => {})
  useEffect(() => {
    openFromTile.current = (to) => {
      if (to === 'pc') openSettings('pc')
      else if (to === 'purifier' && purifierOn) openNote(PURIFIER_TAB)
      else openSettings('air-purifier')
    }
  })
  useEffect(() => onTileOpen((to) => openFromTile.current(to)), [])

  // A module's tab can't open while it's off (a pop-up card, the link shortcut…)
  function tabAllowed(id: string) {
    return id === VIDEO_TAB ? videoOn : id === MAIL_TAB ? mailOn : id === GAMES_TAB ? gamesOn : id === PURIFIER_TAB ? purifierOn : true
  }

  function openNote(id: string) {
    if (!tabAllowed(id)) return
    setOpenTabs((ids) => (ids.includes(id) ? ids : [...ids, id]))
    setActiveId(id)
    if (isNarrowScreen()) setSidebarOpen(false)
    endPeek()
  }

  // A pinned tab is unpinned first. The next open tab: the neighbor in the row as shown.
  // From the tabs as they are now: a question (Delete note?) may have waited while others opened.
  function closeTab(id: string) {
    const shown = tabs.map((tab) => tab.id)
    const order = shown.includes(id) ? shown : openTabs
    const index = order.indexOf(id)
    const remaining = order.filter((tabId) => tabId !== id)
    setPinned((ids) => ids.filter((tabId) => tabId !== id))
    setOpenTabs((ids) => ids.filter((tabId) => tabId !== id))
    setActiveId((active) => (id === active ? (remaining[index] ?? remaining[index - 1] ?? null) : active))
  }

  // Unpinned: the first of the other tabs, right after the line (where it was)
  function togglePin(id: string) {
    if (!pinned.includes(id)) return setPinned([...pinned, id])
    setPinned(pinned.filter((tabId) => tabId !== id))
    setOpenTabs([id, ...openTabs.filter((tabId) => tabId !== id)])
  }

  // A tab dragged among its group: the pinned ones, or the others
  function reorderTabs(ids: string[], isPinned: boolean) {
    if (isPinned) setPinned(ids)
    else setOpenTabs([...openTabs.filter((id) => pinned.includes(id)), ...ids])
  }

  async function newNote() {
    const id = await createNote()
    setNewNoteId(id)
    openNote(id)
  }

  async function askRename(id: string) {
    const note = await db.notes.get(id)
    if (!note) return
    setDialog({
      title: t('Rename note'),
      input: { initial: note.title ?? '', placeholder: t('Leave empty to use the first line (“{title}”)', { title: noteTitle({ ...note, title: null }) }) },
      confirmLabel: t('Rename'),
      onConfirm: (title) => renameNote(id, title),
    })
  }

  async function remindAbout(id: string) {
    const note = await db.notes.get(id)
    if (note) remindNote(note)
  }

  async function askDelete(id: string) {
    const note = await db.notes.get(id)
    if (!note) return
    setDialog({
      title: t('Delete note?'),
      message: t('“{title}” will be deleted. This can’t be undone.', { title: noteTitle(note) }),
      confirmLabel: t('Delete'),
      danger: true,
      onConfirm: () => {
        closeTab(id)
        forgetScroll(id)
        deleteNote(id)
      },
    })
  }

  const shownNote = activeRead?.id === shownId ? activeRead?.note : undefined
  const showNote = shownNote && (openTabs.includes(shownNote.id) || !noteRead)
  const closeSettings = () => {
    setSettingsOpen(false)
    setSettingsStart((start) => ({ key: start.key }))
  }
  const crashedPart = (shownId && PAGE_PARTS[shownId]) || (showNote ? 'note' : 'page')

  return (
    <div className="app">
      {/* Also the window title bar: empty areas marked data-tauri-drag-region move the window */}
      <header
        className="topbar"
        data-tauri-drag-region
        onContextMenu={(e) => {
          // Only the empty spots (they're the ones that move the window): tabs and buttons have their own
          if (!(isPcApp() || import.meta.env.DEV) || !(e.target as HTMLElement).hasAttribute('data-tauri-drag-region')) return
          e.preventDefault()
          setBarMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <button
          className="menu-button"
          onClick={() => {
            // Phone: only one panel at a time (onePanelOnly)
            if (onePanelOnly()) setBoardOpen(false)
            setSidebarOpen(!sidebarOpen)
            endPeek()
          }}
          onPointerEnter={(e) => hoverStart(e, 120)}
          onPointerMove={moveOnMenu}
          onPointerLeave={() => hoverSidebar(false)}
          title={t('Notes')}
        >
          <Menu size={18} />
        </button>
        <TabBar
          tabs={tabs}
          activeId={activeId}
          onSelect={openNote}
          onClose={closeTab}
          onNew={newNote}
          onMenu={(noteId, x, y) => setMenu({ noteId, x, y, tab: true })}
          onRename={askRename}
          onReorder={reorderTabs}
        />
        <div className="drag-space" data-tauri-drag-region />
        <UpdateButton />
        <HelperUpdateButton />
        <UpdatedChip />
        <PurifierButton />
        <PhoneButton />
        <SyncButton />
        <WindowControls />
      </header>

      <div className="body" ref={bodyRef}>
        {!sidebarOpen && (
          <div className="sidebar-edge" onPointerEnter={(e) => hoverStart(e, 60)} onPointerLeave={() => hoverSidebar(false)} />
        )}
        {(sidebarOpen || sidebarPeek) && (
          <CrashBoundary
            fallback={(crash) => (
              <CrashPanel
                crash={crash}
                part="notes-list"
                className={sidebarOpen ? 'sidebar' : 'sidebar peek'}
                onHover={hoverSidebar}
                onClose={() => {
                  setSidebarOpen(false)
                  endPeek()
                }}
              />
            )}
          >
            <Sidebar
              peek={!sidebarOpen}
              onHover={hoverSidebar}
              activeId={activeId}
              onOpen={(id) => {
                openNote(id)
                // A search result: the note jumps to the first match (noteSearch.ts)
                if (searchQuery.trim()) setPendingSearch(id, searchQuery)
              }}
              onClose={() => {
                setSidebarOpen(false)
                endPeek()
              }}
              onMenu={(noteId, x, y) => setMenu({ noteId, x, y })}
              onSettings={() => setSettingsOpen(true)}
              onGames={gamesOn ? () => openNote(GAMES_TAB) : null}
              onReminders={() => openNote(REMINDERS_TAB)}
              onMail={mailOn ? () => openNote(MAIL_TAB) : null}
              onVideo={videoOn ? () => openNote(VIDEO_TAB) : null}
              onPurifier={purifierOn ? () => openNote(PURIFIER_TAB) : null}
              query={searchQuery}
              onQuery={setSearchQuery}
              focusSearch={focusSearch}
              onSearchFocused={() => setFocusSearch(false)}
            />
          </CrashBoundary>
        )}
        {/* key: another tab chosen, a crashed one's message goes */}
        <CrashBoundary key={shownId} fallback={(crash) => <CrashPage crash={crash} part={crashedPart} />}>
          {shownId === REMINDERS_TAB && openTabs.includes(REMINDERS_TAB) ? (
            <RemindersView />
          ) : shownId === GAMES_TAB && gamesOn && openTabs.includes(GAMES_TAB) ? (
            <GamesView />
          ) : shownId === MAIL_TAB && mailOn && openTabs.includes(MAIL_TAB) ? (
            <MailView />
          ) : shownId === VIDEO_TAB && videoOn && openTabs.includes(VIDEO_TAB) ? (
            <VideoView />
          ) : shownId === PURIFIER_TAB && purifierOn && openTabs.includes(PURIFIER_TAB) ? (
            <PurifierView />
          ) : showNote ? (
            // key: a fresh view and editor for each note
            <NoteView key={shownNote.id} note={shownNote} autoFocus={shownNote.id === newNoteId} />
          ) : !noteRead ? (
            <main className="page" />
          ) : (
            <EmptyPage>
              <div className="empty">
                <button className="empty-new" onClick={newNote}>
                  <Plus size={16} /> {t('New note')}
                </button>
                <p>
                  {t('or open one with')} <Menu size={15} className="empty-icon" aria-label={t('the notes button')} />
                </p>
              </div>
            </EmptyPage>
          )}
        </CrashBoundary>
        {boardOpen ? (
          <CrashBoundary
            fallback={(crash) => (
              <CrashPanel crash={crash} part="board" className="board" width={read('syncr.boardWidth', 280)} onClose={() => setBoardOpen(false)}>
                <button className="board-toggle" onClick={() => setBoardOpen(false)} title={t('Hide the Board')}>
                  <ChevronRight size={14} />
                </button>
              </CrashPanel>
            )}
          >
            <Board onClose={() => setBoardOpen(false)} />
          </CrashBoundary>
        ) : (
          // Small tab in the middle of the right edge: opens the Board
          <button
            className="board-toggle"
            onClick={() => {
              // Phone: only one panel at a time (onePanelOnly)
              if (onePanelOnly()) setSidebarOpen(false)
              setBoardOpen(true)
            }}
            title={t('Board')}
          >
            <ChevronLeft size={14} />
          </button>
        )}
      </div>
      {/* The open note's toolbar comes here while the phone's keyboard is open (Toolbar.tsx) */}
      <div id={KEYBOARD_BAR} />

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ...(menu.tab
              ? [
                  pinned.includes(menu.noteId)
                    ? { label: t('Unpin tab'), icon: PinOff, onClick: () => togglePin(menu.noteId) }
                    : { label: t('Pin tab'), icon: Pin, onClick: () => togglePin(menu.noteId) },
                  { label: t('Close tab'), icon: X, onClick: () => closeTab(menu.noteId) },
                ]
              : []),
            ...(isPageTab(menu.noteId)
              ? []
              : [
                  { label: t('Rename'), icon: Pencil, divider: menu.tab, onClick: () => askRename(menu.noteId) },
                  { label: t('Remind me…'), icon: BellPlus, onClick: () => remindAbout(menu.noteId) },
                  { label: t('Delete'), icon: Trash2, danger: true, onClick: () => askDelete(menu.noteId) },
                ]),
          ]}
        />
      )}
      {barMenu && (
        <ContextMenu
          x={barMenu.x}
          y={barMenu.y}
          onClose={() => setBarMenu(null)}
          items={[
            { label: t('Settings'), icon: Settings, detail: shortcutText('settings'), onClick: () => setSettingsOpen(true) },
          ]}
        />
      )}
      <CrashBoundary fallback={windowCrash}>
        <ReminderAlerts />
      </CrashBoundary>
      <CrashBoundary fallback={windowCrash}>
        <RemindWindow />
      </CrashBoundary>
      <CrashBoundary fallback={windowCrash}>
        <ImageViewer />
      </CrashBoundary>
      {dialog && <Dialog request={dialog} onClose={() => setDialog(null)} />}
      {settingsOpen && (
        <CrashBoundary key={settingsStart.key} fallback={(crash) => <CrashWindow crash={crash} part="settings" onClose={closeSettings} />}>
          <SettingsDialog start={settingsStart.start} onClose={closeSettings} />
        </CrashBoundary>
      )}
      <CrashBoundary fallback={windowCrash}>
        <WhatsNew />
      </CrashBoundary>
    </div>
  )
}

// A tab's icon with a count on its corner: the Mail and Video tabs
function CountIcon({ icon, count, title }: { icon: ReactNode; count: number; title: string }) {
  return (
    <span className="tab-icon mail-tab-icon">
      {icon}
      <CountBadge count={count} title={title} max={9} />
    </span>
  )
}

function MailTabIcon() {
  return <CountIcon icon={<SpecialIcon kind="mail" size={14} className="tab-icon" />} count={useMissed().length} title={t('Missed emails')} />
}

function VideoTabIcon() {
  return <CountIcon icon={<SpecialIcon kind="video" size={14} className="tab-icon" />} count={useVideoFeed()?.newCount ?? 0} title={t('New videos')} />
}

// The page when no tab is open; crossfades like the others (animations.ts)
function EmptyPage({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  usePage(ref)
  return (
    <main className="page" ref={ref}>
      {children}
    </main>
  )
}

export default App
