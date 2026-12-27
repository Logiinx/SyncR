import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, removeOldAlertMarks, type CalendarEvent } from './db'
import { isConnected as dropboxConnected } from './dropbox'
import { calendarApi, calendarErrorPasses, calendarErrorText, isConnected } from './google'
import { showError } from './hiccups'
import { eventId } from './eventAlerts'

// The main Google Calendar's events, shown in the Reminders tab (see DECISIONS.md, "Reminders
// become Google Calendar events"). Loaded from Google and kept on this device (db.events), so
// the tab also works offline. Covers the Reminders month grid: this month and the next 11.

const MONTHS_AHEAD = 11 // like the grid's MAX_MONTHS (RemindersView.tsx): 12 months in all
const DAY_MS = 24 * 60 * 60 * 1000
const REFRESH_MS = 5 * 60 * 1000 // while the Reminders tab is open
const MIN_SPIN_MS = 600 // the refresh button's ring, at least
// After a refresh that failed for a passing reason (no network yet after sleep, Google busy): tried
// again by itself, soon at first, then every minute, and as soon as the PC is back online (like Mail)
const RETRY_MS = [5000, 15_000, 60_000]

// Google Calendar's event colors (colorId "1" to "11"): the alert card's line, the Reminders
// list's dot and the month grid's mark. No color (the calendar's own): undefined, each
// place has its default.
const EVENT_COLORS: Record<string, string> = {
  1: '#7986cb', 2: '#33b679', 3: '#8e24aa', 4: '#e67c73', 5: '#f6bf26', 6: '#f4511e',
  7: '#039be5', 8: '#616161', 9: '#3f51b5', 10: '#0b8043', 11: '#d50000',
}
export const eventColor = (colorId?: string): string | undefined => (colorId ? EVENT_COLORS[colorId] : undefined)

// Google's event, the parts we use
interface GoogleEvent {
  id: string
  status: string
  summary?: string
  description?: string
  start: { date?: string; dateTime?: string }
  end: { date?: string; dateTime?: string }
  recurringEventId?: string
  reminders?: { useDefault: boolean; overrides?: { method: string; minutes: number }[] }
  colorId?: string
  htmlLink: string
  recurrence?: string[] // a series: its repeat rule, e.g. ["RRULE:FREQ=WEEKLY"]
  extendedProperties?: { private?: Record<string, string> } // hidden values, only for SyncR
}

const SOURCE = 'syncrSource' // the hidden id of the note, card or email it was made from (remindMe.ts)

interface Reminder {
  method: string
  minutes: number
}

// "2026-10-20" (all-day events) is local midnight; a dateTime has its own time zone
function toTime(when: { date?: string; dateTime?: string }) {
  if (when.dateTime) return Date.parse(when.dateTime)
  const [year, month, day] = when.date!.split('-').map(Number)
  return new Date(year, month - 1, day).getTime()
}

// Descriptions may contain HTML (Google Calendar's editor adds links and line breaks)
function plainText(html: string) {
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n'), 'text/html')
  return (doc.body.textContent ?? '').trim()
}

// Only pop-up notifications count (not emails)
const popups = (reminders: Reminder[]) => reminders.filter((r) => r.method === 'popup').map((r) => r.minutes)

function toEvent(event: GoogleEvent, defaults: Reminder[]): CalendarEvent {
  return {
    id: event.id,
    title: event.summary ?? t('(No title)'),
    description: event.description ? plainText(event.description) : '',
    start: toTime(event.start),
    end: toTime(event.end),
    allDay: !event.start.dateTime,
    seriesId: event.recurringEventId,
    alerts: event.reminders?.useDefault === false ? popups(event.reminders.overrides ?? []) : popups(defaults),
    colorId: event.colorId,
    link: event.htmlLink,
    source: event.extendedProperties?.private?.[SOURCE],
  }
}

let running: Promise<void> | null = null
// Events being moved: shown on their new day before Google has it (moveEvent). before: what Google has;
// sent: ends once Google answered
const moving = new Map<string, { moved: CalendarEvent; before: CalendarEvent; sent: Promise<void> }>()
let shownChanges = 0 // changes shown here before the list was read again: a load that began before one is out of date

// Loads the events again and replaces the stored ones. One at a time: a second call while one
// runs waits for that one. Throws when offline or Google fails (the stored events stay).
export function refreshEvents(): Promise<void> {
  running ??= load().finally(() => (running = null))
  return running
}

// After a change made in Google: loads from now on (a load already running may have asked before the
// change, and would bring the old events back). The change itself is done, so a load that fails is
// only logged: shown as an error, it would make the user do it again (a second event).
export async function reloadAfterChange() {
  await running?.catch(() => {})
  await refreshEvents().catch((e) => console.warn('Calendar refresh failed', e))
}

// What is kept here. From this month's start; on its first day, from a day ago (an alert missed
// yesterday still shows)
function keptDates(now: Date) {
  return {
    from: Math.min(new Date(now.getFullYear(), now.getMonth(), 1).getTime(), now.getTime() - DAY_MS),
    to: new Date(now.getFullYear(), now.getMonth() + MONTHS_AHEAD + 1, 1).getTime(),
  }
}

// After one event was added or changed: shows it at once from Google's own answer, and loads all
// the events again behind it. A repeating event waits for that load (the answer doesn't hold its
// dates). alerts: the ones known here, for an event that uses the calendar's default.
async function showSaved(saved: GoogleEvent, alerts: number[] = []) {
  if (saved.recurrence || !isConnected()) return reloadAfterChange()
  shownChanges++ // before the write: a load running now must not put the old list back
  try {
    const event = toEvent(saved, alerts.map((minutes) => ({ method: 'popup', minutes })))
    const { from, to } = keptDates(new Date())
    if (event.end > from && event.start < to) await db.events.put(moving.get(event.id)?.moved ?? event) // moved again meanwhile: stays there
    else await db.events.delete(event.id)
  } catch (e) {
    console.warn('Could not show the saved event yet', e)
    return reloadAfterChange()
  }
  void reloadAfterChange()
}

async function load(): Promise<void> {
  if (!isConnected()) return
  const changesBefore = shownChanges
  const now = new Date()
  const { from, to } = keptDates(now)
  const params = new URLSearchParams({
    singleEvents: 'true', // a repeating event as one event per date
    orderBy: 'startTime',
    timeMin: new Date(from).toISOString(),
    timeMax: new Date(to).toISOString(),
    maxResults: '2500',
  })
  const events: CalendarEvent[] = []
  let defaults: Reminder[] = []
  for (let pageToken = ''; ; ) {
    if (pageToken) params.set('pageToken', pageToken)
    const page = await calendarApi(`calendars/primary/events?${params}`)
    defaults = page.defaultReminders ?? []
    for (const event of page.items as GoogleEvent[]) {
      if (event.status !== 'cancelled') events.push(toEvent(event, defaults))
    }
    if (!page.nextPageToken) break
    pageToken = page.nextPageToken
  }
  // Postponed in SyncR only (an all-day event, or one that couldn't be moved) and older than the
  // list by now: asked one by one, or the alert would never come back
  const listed = new Set(events.map((event) => event.id))
  const postponed = await db.alertMarks.filter((mark) => !mark.doneAt && (mark.snoozedUntil ?? 0) > now.getTime() - DAY_MS).toArray()
  for (const id of new Set(postponed.map((mark) => eventId(mark.key)))) {
    const event = listed.has(id) ? null : await fetchEvent(id)
    if (event && event.status !== 'cancelled') events.push(toEvent(event, defaults))
  }
  if (!isConnected()) return // disconnected meanwhile: don't bring the events back
  const upToDate = await db.transaction('rw', db.events, async () => {
    if (shownChanges !== changesBefore) return false
    await db.events.clear()
    await db.events.bulkPut(events.map((event) => moving.get(event.id)?.moved ?? event))
    return true
  })
  if (!upToDate) return load() // something changed meanwhile: this list may not have it
}

// ---------- Add, edit, delete (need internet; each reloads the events after) ----------

export type Repeat = 'none' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'

// What the event window (EventDialog.tsx) edits. alert: minutes before the start for the
// notification, null = none, 'keep' = leave the event's alerts as they are (it has several)
export interface EventFields {
  title: string
  description: string
  start: number
  alert: number | null | 'keep'
}

const NEW_EVENT_MS = 15 * 60 * 1000 // the end isn't shown in SyncR; new events last 15 minutes

// Google wants local time ("2026-10-21T10:00:00") with the time zone next to it (needed for
// repeating events, so their time stays the same across daylight saving changes)
function googleTime(time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  const dateTime = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00`
  return { dateTime, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }
}

// Days are counted on the calendar: one with a clock change is 23 or 25 hours long
function daysLater(time: number, days: number) {
  const date = new Date(time)
  return date.setDate(date.getDate() + days)
}

// An all-day event's day: "2026-10-21"
function googleDay(time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  return { date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
}

// others: the event's own alerts of another kind (emails), kept as they are
const googleAlerts = (alert: number | null, others: Reminder[] = []) => ({
  useDefault: false,
  overrides: alert === null ? others : [...others, { method: 'popup', minutes: alert }],
})
const notPopups = (event: GoogleEvent | null) => (event?.reminders?.overrides ?? []).filter((r) => r.method !== 'popup')

// When a repeating event stops: never, after its last day (local, "2026-10-21"), or after a
// number of times in all (counted from the series' first date)
export type RepeatEnd = { kind: 'never' } | { kind: 'until'; day: string } | { kind: 'count'; count: number }

const NO_END: RepeatEnd = { kind: 'never' }

const sameEnd = (a: RepeatEnd, b: RepeatEnd) => JSON.stringify(a) === JSON.stringify(b)

// "20270303T225959Z": a time in UTC, as repeat rules write it
const utcStamp = (date: Date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

// The repeat rule line. The last day counts whole: for a timed event, its last second in local
// time, written in UTC (what Google Calendar writes); for an all-day event, the day itself.
// Exported for the tests (tests/repeatEnd.test.ts), like seriesRepeat.
export function ruleLine(repeat: Exclude<Repeat, 'none'>, end: RepeatEnd, allDay: boolean) {
  let rule = `RRULE:FREQ=${repeat}`
  if (end.kind === 'count') rule += `;COUNT=${end.count}`
  if (end.kind === 'until') {
    const [year, month, day] = end.day.split('-')
    rule += `;UNTIL=${allDay ? year + month + day : utcStamp(new Date(+year, +month - 1, +day, 23, 59, 59))}`
  }
  return rule
}

// A rule's UNTIL as a local day: "20270303", "20270303T225959Z" (UTC) or without the Z (local)
function untilDay(value: string) {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value)
  if (!match) return null
  const [, year, month, day, hours, minutes, seconds, utc] = match
  if (!hours) return `${year}-${month}-${day}`
  const parts = [+year, +month - 1, +day, +hours, +minutes, +seconds] as const
  return googleDay(utc ? Date.UTC(...parts) : new Date(...parts).getTime()).date
}

// id: the same for every try of one event window (newEventId). A first try whose answer got lost
// (timed out) may have made the event: the next one then changes that event, not adding a second.
// source: made with "Remind me…" (CalendarEvent.source).
export async function createEvent(id: string, fields: EventFields, repeat: Repeat, end: RepeatEnd = NO_END, source?: string) {
  const event = {
    summary: fields.title,
    description: fields.description,
    start: googleTime(fields.start),
    end: googleTime(fields.start + NEW_EVENT_MS),
    ...(fields.alert !== 'keep' && { reminders: googleAlerts(fields.alert) }),
    ...(repeat !== 'none' && { recurrence: [ruleLine(repeat, end, false)] }),
    ...(source && { extendedProperties: { private: { [SOURCE]: source } } }),
  }
  let saved: GoogleEvent
  try {
    saved = await calendarApi('calendars/primary/events', { method: 'POST', body: JSON.stringify({ id, ...event }) })
  } catch (e) {
    if ((e as { status?: number }).status !== 409) throw e
    // The first try may have made it repeat: without a repeat now, that goes
    const change = { ...event, recurrence: event.recurrence ?? [] }
    saved = await calendarApi(`calendars/primary/events/${id}`, { method: 'PATCH', body: JSON.stringify(change) })
  }
  await showSaved(saved)
}

// Google allows 0-9 and a-v in an event's id
export const newEventId = () => crypto.randomUUID().replace(/-/g, '')

// Sends only what changed, so what SyncR doesn't show (color, place, guests…) stays. For one
// date of a repeating event, only that date changes (Google keeps it as an exception).
// onSaved (postponing): runs once Google has the change, before the events are loaded again; the
// change then shows with that load.
export async function updateEvent(event: CalendarEvent, fields: EventFields, onSaved?: () => Promise<void>) {
  const changes: Record<string, unknown> = {}
  if (fields.title !== event.title) changes.summary = fields.title
  if (fields.description !== event.description) changes.description = fields.description
  if (fields.start !== event.start) {
    // Keeps the event's length; an all-day event stays all-day (on its new day)
    const length = event.end - event.start
    Object.assign(
      changes,
      event.allDay
        ? { start: googleDay(fields.start), end: googleDay(daysLater(fields.start, Math.round(length / DAY_MS))) }
        : { start: googleTime(fields.start), end: googleTime(fields.start + length) },
    )
  }
  if (fields.alert !== 'keep') changes.reminders = googleAlerts(fields.alert, notPopups(await fetchEvent(event.id)))
  if (Object.keys(changes).length === 0) return
  const saved: GoogleEvent = await calendarApi(`calendars/primary/events/${encodeURIComponent(event.id)}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  })
  if (!onSaved) return showSaved(saved, event.alerts)
  await onSaved()
  await reloadAfterChange()
}

// Moves an event to another start; it keeps its length, and of a repeating event only this date
// moves. Shown there at once; if Google refuses or can't be reached, it goes back and this throws.
// Moved again before Google answered: sent after the first one, or that one could arrive last and win.
// Returns the event as moved (to undo it).
export async function moveEvent(event: CalendarEvent, start: number): Promise<CalendarEvent> {
  const length = event.end - event.start
  const moved = { ...event, start, end: event.allDay ? daysLater(start, Math.round(length / DAY_MS)) : start + length }
  const previous = moving.get(event.id)
  const send = async () => {
    await db.events.put(moved)
    await previous?.sent.catch(() => {})
    await updateEvent(event, { title: event.title, description: event.description, start, alert: 'keep' })
  }
  const move = { moved, before: previous?.before ?? event, sent: send() }
  moving.set(event.id, move)
  try {
    await move.sent
    const latest = moving.get(event.id)
    if (latest === move) moving.delete(event.id)
    else if (latest) latest.before = moved // moved again meanwhile: that one would go back here
  } catch (e) {
    if (moving.get(event.id) === move) {
      moving.delete(event.id)
      await db.events.put(move.before)
      void reloadAfterChange() // no answer in time: Google may have moved it all the same
    }
    throw e
  }
  return moved
}

// Deletes an event. Already gone (410, or 404) counts as done: a first try whose answer got lost
// (timed out) may have deleted it, so trying again must not show an error.
async function deleteById(id: string) {
  try {
    await calendarApi(`calendars/primary/events/${encodeURIComponent(id)}`, { method: 'DELETE' })
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status !== 410 && status !== 404) throw e
  }
  shownChanges++ // a load running now must not bring it back
  await db.events.filter((event) => event.id === id || event.seriesId === id).delete() // gone here even if the reload fails
  await reloadAfterChange()
}

// For one date of a repeating event: only that date goes
export async function deleteEvent(event: CalendarEvent) {
  await deleteById(event.id)
}

// ---------- All events of a repeating event (the series) ----------

// 'custom': a rule SyncR can't show as one of its choices (kept as it is)
export type SeriesRepeat = Exclude<Repeat, 'none'> | 'custom'

// A series' repeat rule as one of the simple choices. Google Calendar writes e.g.
// "RRULE:FREQ=MONTHLY;WKST=MO;INTERVAL=1;BYMONTHDAY=3": its extra parts only repeat what the
// start date says, so that's "Every month". Its end (a last day or a number of times) comes
// apart. Anything more (every 2 weeks, several days, "first Monday") is 'custom'.
export function seriesRepeat(recurrence: string[] = []): { repeat: SeriesRepeat; end: RepeatEnd } {
  const custom = { repeat: 'custom' as const, end: NO_END }
  const rules = recurrence.filter((line) => line.startsWith('RRULE:'))
  if (rules.length !== 1) return custom
  const parts = rules[0].slice('RRULE:'.length).split(';').map((part) => part.split('=')) // i18n-ok
  const freq = parts.find(([key]) => key === 'FREQ')?.[1]
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return custom
  let end: RepeatEnd = NO_END
  const plain = parts.every(([key, value]) => {
    if (key === 'UNTIL' || key === 'COUNT') {
      const day = key === 'UNTIL' ? untilDay(value) : null
      const count = key === 'COUNT' && /^\d+$/.test(value) ? Number(value) : 0
      if (end.kind !== 'never' || (!day && count < 1)) return false // both, or unreadable
      end = day ? { kind: 'until', day } : { kind: 'count', count }
      return true
    }
    return (
      key === 'FREQ' ||
      key === 'WKST' ||
      (key === 'INTERVAL' && value === '1') ||
      (key === 'BYDAY' && /^[A-Z]{2}$/.test(value)) || // one weekday, without "1" (first) etc.
      ((key === 'BYMONTHDAY' || key === 'BYMONTH') && /^\d+$/.test(value))
    )
  })
  return plain ? { repeat: freq, end } : custom
}

const series = (event: CalendarEvent): Promise<GoogleEvent> =>
  calendarApi(`calendars/primary/events/${encodeURIComponent(event.seriesId!)}`)

// For the event window: how the series repeats and when it ends (needs internet)
export async function loadSeriesRepeat(event: CalendarEvent) {
  return seriesRepeat((await series(event)).recurrence)
}

// Changes all events of the series. What changed is found by comparing with this one date
// (event), then applied to the series. A new time applies to all dates; a new date moves the
// whole series by the same number of days (e.g. every 3rd → every 5th of the month).
export async function updateSeries(event: CalendarEvent, fields: EventFields, repeat: SeriesRepeat, end: RepeatEnd) {
  const master = await series(event)
  const { repeat: current, end: currentEnd } = seriesRepeat(master.recurrence)
  const changes: Record<string, unknown> = {}
  if (fields.title !== event.title) changes.summary = fields.title
  if (fields.description !== event.description) changes.description = fields.description
  const days = Math.round((new Date(fields.start).setHours(0, 0, 0, 0) - new Date(event.start).setHours(0, 0, 0, 0)) / DAY_MS)
  if (fields.start !== event.start) {
    // A rule with fixed days (every 3rd) would stay on them: refuse instead of mixing things up
    if (days !== 0 && current === 'custom') {
      throw new Error(t('This event repeats in a way SyncR can’t change: move its dates in Google Calendar.'))
    }
    const start = new Date(toTime(master.start))
    const length = toTime(master.end) - start.getTime()
    start.setDate(start.getDate() + days) // the clock time stays, also across daylight saving changes
    if (event.allDay) {
      const end = daysLater(start.getTime(), Math.round(length / DAY_MS))
      Object.assign(changes, { start: googleDay(start.getTime()), end: googleDay(end) })
    } else {
      const time = new Date(fields.start)
      start.setHours(time.getHours(), time.getMinutes(), 0, 0)
      Object.assign(changes, { start: googleTime(start.getTime()), end: googleTime(start.getTime() + length) })
    }
  }
  if (fields.alert !== 'keep') changes.reminders = googleAlerts(fields.alert, notPopups(master))
  // A new choice or end, or a new day for a simple rule ("on the 3rd" must become "on the 5th"):
  // write the rule again. Other lines (dates deleted on their own) stay.
  if (repeat !== 'custom' && (repeat !== current || !sameEnd(end, currentEnd) || days !== 0)) {
    const others = (master.recurrence ?? []).filter((line) => !line.startsWith('RRULE:'))
    changes.recurrence = [...others, ruleLine(repeat, end, event.allDay)]
  }
  if (Object.keys(changes).length === 0) return
  await calendarApi(`calendars/primary/events/${encodeURIComponent(event.seriesId!)}`, {
    method: 'PATCH',
    body: JSON.stringify(changes),
  })
  await reloadAfterChange()
}

export async function deleteSeries(event: CalendarEvent) {
  await deleteById(event.seriesId!)
}

// ---------- Game release events (games.ts) ----------

// An all-day event on a game's release day, in Grape, with a fixed id ("game<IGDB id>"), so
// two devices always mean the same event and can't make two.
export interface ReleaseEvent {
  id: string
  title: string
  day: number // the release day (its local date counts)
  alert: number // minutes before the day's start (midnight)
}

const GRAPE = '3' // Google's event color "Grape"
const REMOVED_BY_SYNCR = 'syncrRemoved' // private mark: SyncR deleted it (not the user)

// The event, also when deleted (status "cancelled"); null if it never existed
async function fetchEvent(id: string): Promise<GoogleEvent | null> {
  try {
    return await calendarApi(`calendars/primary/events/${encodeURIComponent(id)}`)
  } catch (e) {
    const status = (e as { status?: number }).status
    if (status === 404 || status === 410) return null
    throw e
  }
}

// Makes the event match (new, moved, renamed). One deleted by the user stays deleted, unless
// the release day changed (then it comes back on the new day). One still there keeps the color and
// alert the user gave it. Returns true if Google changed.
export async function saveReleaseEvent(release: ReleaseEvent): Promise<boolean> {
  const event = await fetchEvent(release.id)
  const wanted = {
    summary: release.title,
    start: googleDay(release.day),
    end: googleDay(daysLater(release.day, 1)),
  }
  const added = { ...wanted, colorId: GRAPE, reminders: googleAlerts(release.alert) }
  const path = `calendars/primary/events/${encodeURIComponent(release.id)}`
  if (!event) {
    await calendarApi('calendars/primary/events', { method: 'POST', body: JSON.stringify({ id: release.id, ...added }) })
    return true
  }
  const sameDay = event.start.date === wanted.start.date
  if (event.status === 'cancelled') {
    const removedBySyncR = event.extendedProperties?.private?.[REMOVED_BY_SYNCR] === 'yes'
    if (sameDay && !removedBySyncR) return false // the user deleted it
    await calendarApi(path, {
      method: 'PATCH',
      body: JSON.stringify({ ...added, status: 'confirmed', extendedProperties: { private: { [REMOVED_BY_SYNCR]: '' } } }),
    })
    return true
  }
  if (sameDay && event.summary === release.title) return false // as wanted
  await calendarApi(path, { method: 'PATCH', body: JSON.stringify(wanted) })
  return true
}

// Deletes the event if it exists and its day hasn't come yet (a game moves to "To buy" on its
// release day: its event stays). Marked first, so saveReleaseEvent() knows SyncR deleted it.
// Returns true if Google changed.
export async function removeReleaseEvent(id: string): Promise<boolean> {
  const event = await fetchEvent(id)
  if (!event || event.status === 'cancelled' || toTime(event.start) <= Date.now()) return false
  const path = `calendars/primary/events/${encodeURIComponent(id)}`
  await calendarApi(path, { method: 'PATCH', body: JSON.stringify({ extendedProperties: { private: { [REMOVED_BY_SYNCR]: 'yes' } } }) })
  await calendarApi(path, { method: 'DELETE' })
  return true
}

// ---------- Price alerts (priceWatch.ts) ----------

// A short event a few minutes from now, in Grape like the release events, with an alert at its
// start: the PC shows its card, Google notifies the phone (an event starting right now could be
// past before the phone hears of it). Its id is fixed per watch: when both devices see the
// price, the second one finds it already there (409) and makes no other.
export async function savePriceAlertEvent(alert: { id: string; title: string; description: string; start: number }) {
  try {
    await calendarApi('calendars/primary/events', {
      method: 'POST',
      body: JSON.stringify({
        id: alert.id,
        summary: alert.title,
        description: alert.description,
        start: googleTime(alert.start),
        end: googleTime(alert.start + NEW_EVENT_MS),
        colorId: GRAPE,
        reminders: googleAlerts(0),
      }),
    })
  } catch (e) {
    if ((e as { status?: number }).status !== 409) throw e
  }
  await reloadAfterChange()
}

// Started once by the app: keeps the events fresh in the background too, for their alerts
// (eventAlerts.ts): at start, every 10 minutes, when the app comes back to the front, and as soon as
// Google Calendar is connected.
// Errors (offline…) are only logged: the stored events stay.
const BACKGROUND_REFRESH_MS = 10 * 60 * 1000
let checking = false
export function startCalendarChecks() {
  if (checking) return
  checking = true
  const check = () => {
    // With Dropbox, sync does this (they must go from there too, or they'd come back)
    if (!dropboxConnected()) removeOldAlertMarks().catch((e) => console.warn('Could not clean up event alerts', e))
    refreshEvents().catch((e) => console.warn('Calendar refresh failed', e))
  }
  check()
  window.setInterval(check, BACKGROUND_REFRESH_MS)
  window.addEventListener('online', check)
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check())
  let connected = isConnected()
  window.addEventListener('google-change', () => { // also sent each time the sign-in is renewed
    const before = connected
    connected = isConnected()
    if (connected && !before) check()
  })
}

// For the Reminders tab: the stored events (soonest first), refreshed when the tab opens, every
// 5 minutes while it's open, when the app comes back to the front or the PC back online, and soon
// after a refresh that failed for a passing reason (RETRY_MS). error: the last refresh
// failed (the stored events still show); a passing one only once its retry fails too
// (hiccups.ts). refresh: the refresh button (refreshing: running).
export function useCalendarEvents() {
  const events = useLiveQuery(async () => (await db.events.toArray()).sort((a, b) => a.start - b.start), [])
  const [connected, setConnected] = useState(isConnected)
  const [error, setError] = useState<{ text: string; details: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const retry = useRef({ on: false, timer: 0, count: 0 })

  useEffect(() => {
    const onChange = () => setConnected(isConnected())
    window.addEventListener('google-change', onChange)
    return () => window.removeEventListener('google-change', onChange)
  }, [])

  useEffect(() => {
    if (!connected) return
    const onVisible = () => document.visibilityState === 'visible' && refresh()
    retry.current.on = true
    refresh()
    const timer = setInterval(refresh, REFRESH_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refresh)
    return () => {
      retry.current.on = false
      clearInterval(timer)
      clearTimeout(retry.current.timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refresh)
    }
  }, [connected])

  // The ring stays at least MIN_SPIN_MS: a refresh often takes a fraction of a second, and
  // a ring that only flashes looks like a glitch
  function refresh() {
    clearTimeout(retry.current.timer)
    retry.current.timer = 0
    // Read now: overlapping refreshes share one load, and the first to fail schedules the retry
    const failedBefore = retry.current.count > 0
    setRefreshing(true)
    const minSpin = new Promise((resolve) => setTimeout(resolve, MIN_SPIN_MS))
    return Promise.all([refreshEvents(), minSpin])
      .then(() => {
        retry.current.count = 0
        setError(null)
      })
      .catch((e) => {
        if (showError(calendarErrorPasses(e), failedBefore)) setError({ text: calendarErrorText(e), details: e instanceof Error ? e.message : String(e) })
        // Overlapping refreshes share one load (refreshEvents): its failure counts once
        if (!retry.current.on || !calendarErrorPasses(e) || retry.current.timer) return
        retry.current.timer = window.setTimeout(refresh, RETRY_MS[Math.min(retry.current.count++, RETRY_MS.length - 1)])
      })
      .finally(() => setRefreshing(false))
  }

  return { events, connected, error, refresh, refreshing }
}
