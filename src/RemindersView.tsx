import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { useLiveQuery } from 'dexie-react-hooks'
import { ExternalLink, Pencil, Plus, RefreshCw, Repeat, Trash2 } from 'lucide-react'
import ContextMenu from './ContextMenu'
import EndingMenu from './EndingMenu'
import Dialog, { type DialogRequest } from './Dialog'
import GameDialog from './GameDialog'
import Cover, { onCover } from './GameCover'
import MonthGrid, { byDay, dayKey, sameMonth } from './MonthGrid'
import { calendarLayouts, type CalendarLayout } from './GameCalendar'
import { FillSwitch } from './tabLines'
import { useNarrow } from './useNarrow'
import { releaseCountdown, releaseEventId, removeGameQuestion } from './games'
import { gameMenuAt, gameMenuItems, type GameMenu } from './gameMenu'
import { db, type CalendarEvent, type Game } from './db'
import { deleteEvent, deleteSeries, eventColor, moveEvent, useCalendarEvents } from './calendarEvents'
import EventDialog, { startOnDay } from './EventDialog'
import EventPreview from './EventPreview'
import ErrorBox from './ErrorBox'
import { openSettings } from './openSettings'
import { connectFirst } from './RemindWindow'
import { moveItem } from './EventMove'
import { dragEvent } from './eventDrag'
import UndoMessage, { UNDO_MS } from './UndoMessage'
import Spinner from './Spinner'
import { openLink } from './links'
import { useLocalState } from './localState'
import { formatDue } from './reminders'
import { clockTime, dayInWords, monthTitle } from './dates'
import { takeAlertEvent } from './dueReminders'
import { priceEventGame } from './priceWatch'
import { useListItems, usePage } from './animations'

// The Reminders tab (opened from "Reminders" in the sidebar). A month grid with your Google
// Calendar's events (calendarEvents.ts) and your Waiting games (exact release dates), or the
// list (soonest first), with a switch. Opens on the grid on the PC, on the list on a phone.
// Click an event = preview (a game: its details), right-click / long press an event = menu.
// Uses the Games tab's page layout (.games) and group titles.

const MIN_MONTHS = 3 // the grid shows at least this month and the next two...
const MAX_MONTHS = 12 // ...and at most a year, up to the last upcoming event or release

function RemindersView() {
  const pageRef = useRef<HTMLElement>(null)
  usePage(pageRef)
  const waitingGames = useLiveQuery(
    () => db.games.filter((g) => !g.deleted && g.status === 'waiting' && !!g.releaseDate).toArray(),
    [],
  )
  // The main Google Calendar's events (calendarEvents.ts). The release events of Waiting games
  // (games.ts) are left out: the game shows instead (with its cover). Once out, the game moves
  // to "To buy" and its event shows like any other.
  const gameEventIds = new Set((waitingGames ?? []).map(releaseEventId))
  const calendar = useCalendarEvents()
  // "Hide repeating" (per device): repeating events leave the list and grid, so the next real
  // events are easy to see. Their alerts still come (eventAlerts.ts reads all events)
  const [hideRepeating, setHideRepeating] = useLocalState('syncr.hideRepeating', false)
  const events = (calendar.events ?? []).filter(
    (event) => !gameEventIds.has(event.id) && !(hideRepeating && event.seriesId),
  )
  const narrow = useNarrow()
  // Two choices, one per width: a narrow window or a folded phone opens on the list, a wide one on
  // the grid, and each keeps its own when the width changes
  const wideLayout = useLocalState<CalendarLayout>('syncr.remindersLayout', 'grid')
  const narrowLayout = useLocalState<CalendarLayout>('syncr.remindersLayoutPhone', 'list')
  const [layout, setLayout] = narrow ? narrowLayout : wideLayout
  const grid = layout === 'grid'
  // Events and games added or removed grow in and shrink out (the list, not the month grid);
  // not when "Hide repeating" or the layout changes the whole list
  const listRef = useRef<HTMLDivElement>(null)
  useListItems(listRef, `${grid}-${hideRepeating}`)
  const [openGame, setOpenGame] = useState<string | null>(null) // a game's details
  // The game opened by "Watch price…": its price alerts first (an id, like GamesView: a window
  // closed another way, e.g. by Remove, mustn't pass it on to the next game opened)
  const [openWatch, setOpenWatch] = useState<string | null>(null)
  const [gameMenu, setGameMenu] = useState<GameMenu | null>(null)
  const [endingMenu, setEndingMenu] = useState<GameMenu | null>(null) // "How did it end?" (Playing → Library)
  const openGameMenu = (game: Game, x: number, y: number, cover: boolean) => gameMenuAt(game, x, y, cover).then(setGameMenu)
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | 'new' | null>(null)
  const [newEventStart, setNewEventStart] = useState<number | undefined>() // added from a day in the grid
  const [dayMenu, setDayMenu] = useState<{ date: Date; x: number; y: number } | null>(null)
  const [previewEvent, setPreviewEvent] = useState<CalendarEvent | null>(null) // left click: shown big
  const [eventMenu, setEventMenu] = useState<{ event: CalendarEvent; x: number; y: number } | null>(null)
  const [dialog, setDialog] = useState<DialogRequest | null>(null)

  // "Moved to 25 December · Undo", a few seconds after a move
  const [undo, setUndo] = useState<{ label: string; restore: () => void } | null>(null)
  useEffect(() => {
    if (!undo) return
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [undo])

  // A click on an alert card (dueReminders.ts): show its event (a Waiting game's release event or
  // a price alert: the game)
  useEffect(() => {
    const show = async () => {
      const id = takeAlertEvent()
      if (!id) return
      const priceGame = priceEventGame(id)
      const watched = priceGame ? await db.games.get(priceGame) : undefined
      if (watched && !watched.deleted) return setOpenGame(watched.id)
      const games = await db.games.filter((g) => !g.deleted && g.status === 'waiting' && !!g.releaseDate).toArray()
      const game = games.find((g) => releaseEventId(g) === id)
      if (game) return setOpenGame(game.id)
      const event = await db.events.get(id)
      if (event) setPreviewEvent(event)
    }
    show()
    window.addEventListener('open-alert-event', show)
    return () => window.removeEventListener('open-alert-event', show)
  }, [])

  // Redraw every 30 s, so events that have started leave the list and fade in the grid
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  // List: calendar events (not started yet; all-day ones until their day is over) and Waiting
  // games (by release day) together, soonest first
  const upcoming = [
    ...events.filter((event) => (event.allDay ? event.end : event.start) > now).map((event) => ({ time: event.start, event })),
    ...(waitingGames ?? []).map((game) => ({ time: game.releaseDate!, game })),
  ].sort((a, b) => a.time - b.time)

  // New things go to Google Calendar, so it must be connected on this device
  function newEvent(day?: Date) {
    if (calendar.connected) {
      setNewEventStart(day && startOnDay(day))
      setEditingEvent('new')
    } else setDialog(connectFirst())
  }

  // Deleting needs internet: if it fails, the event stays and a message says why.
  // A repeating event: only this date, unless "All events in the series" is ticked.
  function askDeleteEvent(event: CalendarEvent) {
    setDialog({
      title: t('Delete event?'),
      message: event.seriesId
        ? t('“{title}” will be deleted from your Google Calendar. Only this date, unless you tick the box.', { title: event.title })
        : t('“{title}” will be deleted from your Google Calendar.', { title: event.title }),
      checkbox: event.seriesId ? t('All events in the series') : undefined,
      confirmLabel: t('Delete'),
      danger: true,
      onConfirm: (_, wholeSeries) => {
        setEditingEvent(null)
        setPreviewEvent(null)
        const remove = wholeSeries ? deleteSeries : deleteEvent
        remove(event).catch((e) =>
          setDialog({
            title: t('Couldn’t delete the event'),
            message: e instanceof Error ? e.message : String(e),
            confirmLabel: 'OK',
            noCancel: true,
            onConfirm: () => {},
          }),
        )
      },
    })
  }

  // Shown on its new day at once; if Google can't be reached, it goes back and a message says why
  async function move(event: CalendarEvent, start: number, undoing = false) {
    setUndo(null)
    try {
      const moved = await moveEvent(event, start)
      if (undoing) return
      const newTime = !event.allDay && clockTime(start) !== clockTime(event.start)
      const when = newTime ? `${dayInWords(start)}, ${clockTime(start)}` : dayInWords(start)
      setUndo({ label: t('Moved to {when}', { when }), restore: () => void move(moved, event.start, true) })
    } catch (e) {
      setDialog({
        title: t('Couldn’t move the event'),
        message: e instanceof Error ? e.message : String(e),
        confirmLabel: 'OK',
        noCancel: true,
        onConfirm: () => {},
      })
    }
  }

  async function askRemoveGame(id: string) {
    const game = await db.games.get(id)
    if (!game) return
    setDialog(await removeGameQuestion(game, () => setOpenGame(null)))
  }

  // A calendar event in the list: its title, its description as the note
  const eventRow = (event: CalendarEvent) => (
    <button
      key={event.id}
      data-item={event.id}
      className="reminder-row"
      onClick={() => setPreviewEvent(event)}
      onContextMenu={(e) => {
        e.preventDefault()
        setEventMenu({ event, x: e.clientX, y: e.clientY })
      }}
    >
      {/* A dot in the event's Google color (blue without one), like a Mail row's account dot */}
      <span className="menu-swatch" style={{ background: eventColor(event.colorId) ?? 'var(--link)' }} />
      <span className="reminder-row-text">
        <span className="reminder-text" title={event.title}>{event.title}</span>
        {event.description && <span className="reminder-row-note" title={event.description}>{event.description}</span>}
      </span>
      <span className="reminder-due">
        {formatDue(event.start, event.allDay)}
        {event.seriesId && <Repeat size={12} aria-label={t('Repeating event')} />}
      </span>
    </button>
  )

  // A Waiting game in the list: small cover, name, release day and countdown ("in 12 days"; not
  // for Today / Tomorrow, which already say it). Its release event's alert is in its details.
  // Right-click: the same menu as in Games.
  const gameRow = (game: Game) => {
    const countdown = releaseCountdown(game.releaseDate)
    return (
      <button
        key={game.id}
        data-item={game.id}
        className="reminder-row"
        onClick={() => setOpenGame(game.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          openGameMenu(game, e.clientX, e.clientY, onCover(e))
        }}
      >
        <Cover coverId={game.coverId} />
        <span className="reminder-row-text">
          <span className="reminder-text" title={game.name}>{game.name}</span>
          <span className="reminder-row-note">{t('Comes out')}</span>
        </span>
        <span className="reminder-due">
          {formatDue(game.releaseDate!, true)}
          {countdown !== t('today') && countdown !== t('tomorrow') && ` · ${countdown}`}
        </span>
      </button>
    )
  }

  return (
    <main className="page games-page" ref={pageRef}>
      <div className="games" ref={listRef}>
        {/* One row: New event on the left; refresh and grid / list on the right */}
        <div className="games-views reminders-toolbar">
          <button className="reminders-new" onClick={() => newEvent()}>
            <Plus size={15} /> {t('New event')}
          </button>
          <div className="reminders-tools">
            {calendar.connected && (
              <label
                className="reminders-hide-repeating"
                title={t('Hide repeating events here (they stay in Google Calendar, and still alert)')}
              >
                <input type="checkbox" checked={hideRepeating} onChange={(e) => setHideRepeating(e.target.checked)} />
                {t('Hide repeating')}
              </label>
            )}
            {calendar.connected && (
              <button
                className="reminders-refresh"
                onClick={calendar.refresh}
                disabled={calendar.refreshing}
                title={t('Refresh events from Google Calendar')}
              >
                {calendar.refreshing ? (
                  <Spinner label={t('Refreshing')} />
                ) : (
                  <RefreshCw size={15} />
                )}
              </button>
            )}
            <FillSwitch className="calendar-layouts" options={calendarLayouts()} value={layout} onChange={setLayout} />
          </div>
        </div>

        {/* The last refresh failed: the stored events still show */}
        {calendar.error && (
          <ErrorBox
            title={t('Couldn’t refresh Google Calendar')}
            detail={<>{calendar.error.text}<div>{t('The last loaded events are still here.')}</div></>}
            tooltip={calendar.error.details}
            action={calendar.connected
              ? { label: t('Try again'), onClick: () => void calendar.refresh(), busy: calendar.refreshing }
              : { label: t('Connect…'), onClick: () => openSettings('alerts') }}
          />
        )}
        {grid && waitingGames && (
          <ReminderGrid
            events={events}
            games={waitingGames}
            now={now}
            onOpenEvent={setPreviewEvent}
            onEventMenu={(event, x, y) => setEventMenu({ event, x, y })}
            onMoveEvent={(event, start) => void move(event, start)}
            onNewEvent={newEvent}
            onDayMenu={(date, x, y) => setDayMenu({ date, x, y })}
            onGame={setOpenGame}
            onGameMenu={openGameMenu}
          />
        )}
        {!grid && waitingGames && calendar.events && upcoming.length === 0 && (
          <p className="games-empty">{t('No reminders yet')}</p>
        )}
        {/* One group per month ("November 2026 3"), for an easier read of what's coming */}
        {!grid &&
          byMonth(upcoming).map(({ month, items }) => (
            <section key={month} className="games-group">
              <h3 className="games-group-title">
                {month} <span className="games-count">{items.length}</span>
              </h3>
              {items.map((item) =>
                'event' in item ? eventRow(item.event) : gameRow(item.game),
              )}
            </section>
          ))}
      </div>

      {editingEvent && (
        <EventDialog
          event={editingEvent === 'new' ? null : editingEvent}
          start={newEventStart}
          onDelete={askDeleteEvent}
          onClose={() => setEditingEvent(null)}
        />
      )}
      {previewEvent && (
        <EventPreview
          event={previewEvent}
          onEdit={() => {
            setPreviewEvent(null)
            setEditingEvent(previewEvent)
          }}
          onDelete={() => askDeleteEvent(previewEvent)}
          onClose={() => setPreviewEvent(null)}
        />
      )}
      {eventMenu && (
        <ContextMenu
          x={eventMenu.x}
          y={eventMenu.y}
          onClose={() => setEventMenu(null)}
          header={{ title: eventMenu.event.title, subtitle: formatDue(eventMenu.event.start, eventMenu.event.allDay) }} // what was right-clicked, like Mail's
          items={[
            { label: t('Edit'), icon: Pencil, onClick: () => setEditingEvent(eventMenu.event) },
            moveItem(eventMenu.event, (start) => void move(eventMenu.event, start)),
            { label: t('Open in Google Calendar'), icon: ExternalLink, onClick: () => openLink(eventMenu.event.link) },
            { label: t('Delete'), icon: Trash2, danger: true, onClick: () => askDeleteEvent(eventMenu.event) },
          ]}
        />
      )}
      {dayMenu && (
        <ContextMenu
          x={dayMenu.x}
          y={dayMenu.y}
          onClose={() => setDayMenu(null)}
          items={[{ label: t('New event'), icon: Plus, onClick: () => newEvent(dayMenu.date) }]}
        />
      )}
      {gameMenu && (
        <ContextMenu
          x={gameMenu.x}
          y={gameMenu.y}
          onClose={() => setGameMenu(null)}
          items={gameMenuItems(gameMenu.game, {
            pinned: gameMenu.pinned,
            hltbId: gameMenu.hltbId,
            place: gameMenu.place,
            onCover: gameMenu.onCover,
            onAsk: setDialog,
            onAskEnding: () => setEndingMenu(gameMenu),
            onWatch: () => {
              setOpenWatch(gameMenu.game.id)
              setOpenGame(gameMenu.game.id)
            },
            onRemove: () => askRemoveGame(gameMenu.game.id),
          })}
        />
      )}
      {endingMenu && <EndingMenu game={endingMenu.game} x={endingMenu.x} y={endingMenu.y} onClose={() => setEndingMenu(null)} />}
      {openGame && (
        <GameDialog
          id={openGame}
          focusWatch={openWatch === openGame}
          onClose={() => {
            setOpenGame(null)
            setOpenWatch(null)
          }}
          onRemove={() => askRemoveGame(openGame)}
        />
      )}
      {dialog && <Dialog request={dialog} onClose={() => setDialog(null)} />}
      {undo && (
        <div className="page-undo-spot">
          <UndoMessage className="page-undo" label={undo.label} onUndo={undo.restore} />
        </div>
      )}
    </main>
  )
}


// The list's items (sorted by time) in groups per month: "November 2026" and its items
function byMonth<T extends { time: number }>(items: T[]) {
  const groups: { month: string; items: T[] }[] = []
  for (const item of items) {
    const month = monthTitle(new Date(item.time))
    if (groups.at(-1)?.month === month) groups.at(-1)!.items.push(item)
    else groups.push({ month, items: [item] })
  }
  return groups
}

// Month grid: calendar events ("14:30 Call the bank", on their first day; all-day ones without a
// time) and Waiting games (cover + name) on their day. Today's timed events fade once
// their start time has passed (all-day ones with their day). From this month to the last upcoming
// event or release, at least 3 months, at most 12. A click or right-click on the empty part of
// today or a later day adds an event there; an event is dragged to another day (eventDrag.ts).
function ReminderGrid(props: {
  events: CalendarEvent[]
  games: Game[]
  now: number
  onOpenEvent: (event: CalendarEvent) => void
  onEventMenu: (event: CalendarEvent, x: number, y: number) => void
  onMoveEvent: (event: CalendarEvent, start: number) => void // dragged to another day (with a mouse)
  onNewEvent: (day: Date) => void
  onDayMenu: (day: Date, x: number, y: number) => void
  onGame: (id: string) => void
  onGameMenu: (game: Game, x: number, y: number, cover: boolean) => void
}) {
  const { events, games } = props
  const today = new Date()
  const eventsByDay = byDay(events, (e) => e.start)
  const gamesByDay = byDay(games, (g) => g.releaseDate!)
  const last = Math.max(
    ...events.map((e) => e.start),
    ...games.map((g) => g.releaseDate!),
    0,
  )
  const lastMonth = last ? (new Date(last).getFullYear() - today.getFullYear()) * 12 + new Date(last).getMonth() - today.getMonth() : 0
  const monthCount = Math.min(MAX_MONTHS, Math.max(MIN_MONTHS, lastMonth + 1))
  const months = Array.from({ length: monthCount }, (_, i) => new Date(today.getFullYear(), today.getMonth() + i, 1))

  return (
    <MonthGrid
      months={months}
      onDayClick={props.onNewEvent}
      onDayMenu={props.onDayMenu}
      count={(first) =>
        events.filter((e) => sameMonth(new Date(e.start), first)).length +
        games.filter((g) => sameMonth(new Date(g.releaseDate!), first)).length
      }
      renderDay={(date) => (
        <>
          {(eventsByDay.get(dayKey(date)) ?? []).map((event) => (
            <button
              key={event.id}
              className={`calendar-reminder${!event.allDay && event.start <= props.now ? ' past' : ''}`}
              onClick={() => props.onOpenEvent(event)}
              onPointerDown={(e) => dragEvent(e, event, (start) => props.onMoveEvent(event, start))}
              onContextMenu={(e) => {
                e.preventDefault()
                props.onEventMenu(event, e.clientX, e.clientY)
              }}
              title={event.description ? `${event.title}\n${event.description}` : event.title}
              style={{ '--event': eventColor(event.colorId) } as React.CSSProperties}
            >
              {!event.allDay && <span className="calendar-reminder-time">{clockTime(event.start)}</span>}
              {event.seriesId && <Repeat size={11} className="calendar-repeat" aria-label={t('Repeating event')} />} {event.title}
            </button>
          ))}
          {(gamesByDay.get(dayKey(date)) ?? []).map((game) => (
            <button
              key={game.id}
              className="calendar-game"
              onClick={() => props.onGame(game.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                props.onGameMenu(game, e.clientX, e.clientY, onCover(e))
              }}
              title={game.name}
            >
              <Cover coverId={game.coverId} />
              <span>{game.name}</span>
            </button>
          ))}
        </>
      )}
    />
  )
}
export default RemindersView
