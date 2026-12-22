import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Changing calendar events (calendarEvents.ts, eventAlerts.ts) against a small stand-in for Google
// Calendar: a change that's done must not look failed, and a postponed alert must come back.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, currentLanguage: () => 'en', locale: () => 'en', capitalize: (text: string) => text }))
vi.mock('../src/dropbox', () => ({ isConnected: () => false }))
vi.mock('../src/device', () => ({ deviceName: () => 'PC' }))

interface Fake { id: string; status: string; start: { dateTime?: string; date?: string }; [key: string]: unknown }
let google = new Map<string, Fake>()
let listed: (event: Fake) => boolean = () => true // whether the list brings it (its dates)
let asked: string[] = []
// Runs before each request; may throw (offline)
let before: (method: string, path: string) => Promise<void> | void = () => {}
let after: (method: string, path: string) => Promise<void> | void = () => {}
const refused = (status: number) => Object.assign(new Error(`refused (${status})`), { status })

vi.mock('../src/google', () => ({
  isConnected: () => true,
  calendarErrorPasses: () => false,
  calendarApi: async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? 'GET'
    const [address, query] = path.split('?')
    const id = address.split('/')[3]
    asked.push(`${method} ${id ?? (query ? 'list' : '')}`.trim())
    await before(method, path)
    const body = init.body ? JSON.parse(init.body) : undefined
    let answer: unknown = null
    if (method === 'GET' && !id) answer = { items: structuredClone([...google.values()].filter(listed)) }
    else if (method === 'POST') {
      if (google.has(body.id)) throw refused(409)
      google.set(body.id, { status: 'confirmed', htmlLink: '', ...body })
      answer = structuredClone(google.get(body.id))
    } else if (!google.has(id)) throw refused(404)
    else if (method === 'GET') answer = structuredClone(google.get(id))
    else if (method === 'PATCH') {
      google.set(id, { ...google.get(id)!, ...body })
      answer = structuredClone(google.get(id))
    }
    else google.delete(id)
    await after(method, path)
    return answer
  },
}))

;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { db } = await import('../src/db')
const { createEvent, deleteEvent, moveEvent, newEventId, refreshEvents, updateEvent } = await import('../src/calendarEvents')
const { listEventAlerts, snoozeAlert } = await import('../src/eventAlerts')

const HOUR = 3_600_000
const at = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR
const popup = (...minutes: number[]) => ({ useDefault: false, overrides: minutes.map((m) => ({ method: 'popup', minutes: m })) })
const timed = (id: string, start: number, reminders: object = popup(0)): Fake => ({
  id, status: 'confirmed', summary: id, htmlLink: '', reminders,
  start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + HOUR).toISOString() },
})
const fields = { title: 'Call', description: '', start: at, alert: 0 }
const titles = async () => (await db.events.toArray()).map((event) => event.title).sort()

// Once the lists being read behind a change are in
const settled = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20))
  await refreshEvents()
}

beforeEach(async () => {
  before = after = () => {}
  await settled() // nothing left running from the test before
  google = new Map()
  listed = () => true
  asked = []
  await Promise.all([db.events.clear(), db.alertMarks.clear(), db.settings.clear()])
})

test('an event is added even if the reload after it fails', async () => {
  before = (method) => { if (method === 'GET') throw new Error('offline') }
  await createEvent(newEventId(), fields, 'none')
  expect(google.size).toBe(1)
})

test('an event made with “Remind me…” keeps what it leads back to', async () => {
  const id = newEventId()
  await createEvent(id, fields, 'none', undefined, 'note:abc')
  expect(google.get(id)).toMatchObject({ extendedProperties: { private: { syncrSource: 'note:abc' } } })
  await settled()
  await updateEvent((await db.events.get(id))!, { ...fields, title: 'Call back', alert: 'keep' })
  await moveEvent((await db.events.get(id))!, at + HOUR)
  await settled()
  expect(await db.events.get(id)).toMatchObject({ title: 'Call back', start: at + HOUR, source: 'note:abc' })
  await createEvent(newEventId(), fields, 'none')
  expect((await db.events.toArray()).filter((event) => event.source)).toHaveLength(1)
})

test('adding again after a lost answer changes the same event', async () => {
  const id = newEventId()
  expect(id).toMatch(/^[0-9a-v]{5,}$/)
  after = (method) => { if (method === 'POST') throw new Error('timed out') }
  await expect(createEvent(id, fields, 'none')).rejects.toThrow()
  after = () => {}
  await createEvent(id, { ...fields, title: 'Call back' }, 'none')
  expect(await titles()).toEqual(['Call back'])
})

test('a change shows even if an older load was running', async () => {
  google.set('old', timed('old', at))
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let first = true
  after = (method) => { if (method === 'GET' && first) { first = false; return held } }
  const running = refreshEvents() // asked before the changes, answers after them
  const change = createEvent(newEventId(), fields, 'none')
  await new Promise((resolve) => setTimeout(resolve, 20))
  release()
  await Promise.all([running, change])
  expect(await titles()).toEqual(['Call', 'old'])
})

// Holds the answers to the list back until release() is called
function holdLists() {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  after = (method, path) => (method === 'GET' && path.includes('?') ? held : undefined)
  return () => { after = () => {}; release() }
}

test('adding and changing one event don’t wait for the list to be read again', async () => {
  const release = holdLists()
  const id = newEventId()
  await createEvent(id, fields, 'none')
  expect(await db.events.toArray()).toMatchObject([{ id, title: 'Call', start: at, alerts: [0] }])
  await updateEvent((await db.events.get(id))!, { ...fields, start: at + HOUR, alert: 'keep' })
  expect(await db.events.get(id)).toMatchObject({ start: at + HOUR, alerts: [0] })
  release()
  await settled()
  expect(await db.events.get(id)).toMatchObject({ start: at + HOUR, alerts: [0] })
})

test('a repeating event still waits for its dates', async () => {
  const release = holdLists()
  let done = false
  const adding = createEvent(newEventId(), fields, 'WEEKLY').then(() => (done = true))
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(done).toBe(false)
  expect(await titles()).toEqual([])
  release()
  await adding
  expect(await titles()).toEqual(['Call'])
})

test('an older load never brings the old list back, even for a moment', async () => {
  google.set('gone', timed('gone', at))
  google.set('moved', timed('moved', at))
  await refreshEvents()
  const [gone, moved] = [(await db.events.get('gone'))!, (await db.events.get('moved'))!]
  const release = holdLists()
  const running = refreshEvents() // holds the list from before the changes
  await new Promise((resolve) => setTimeout(resolve, 20))
  const deleting = deleteEvent(gone)
  await createEvent(newEventId(), fields, 'none')
  await updateEvent(moved, { title: 'moved', description: '', start: at + HOUR, alert: 'keep' })
  const seen: string[] = []
  const look = async () => seen.push((await db.events.toArray()).map((e) => `${e.title} ${e.start - at}`).sort().join(', '))
  await look()
  release()
  for (let i = 0; i < 10; i++) { await look(); await new Promise((resolve) => setTimeout(resolve, 2)) }
  await Promise.all([running, deleting])
  await look()
  expect(new Set(seen)).toEqual(new Set([`Call 0, moved ${HOUR}`]))
})

test('an event that uses the calendar’s default alert keeps it when it moves', async () => {
  google.set('a', timed('a', at, { useDefault: true }))
  const event = { id: 'a', title: 'a', description: '', start: at, end: at + HOUR, allDay: false, alerts: [30], link: '' }
  const release = holdLists()
  await updateEvent(event, { title: 'a', description: '', start: at + HOUR, alert: 'keep' })
  expect(await db.events.get('a')).toMatchObject({ start: at + HOUR, alerts: [30] })
  release()
  await settled()
})

test('an event moved out of the dates kept here leaves the list', async () => {
  google.set('a', timed('a', at))
  await refreshEvents()
  before = (method) => { if (method === 'GET') throw new Error('offline') }
  await updateEvent((await db.events.get('a'))!, { title: 'a', description: '', start: at + 500 * 24 * HOUR, alert: 'keep' })
  expect(await titles()).toEqual([])
})

test('a deleted event goes, even if the reload fails', async () => {
  google.set('a', timed('a', at))
  await refreshEvents()
  before = (method) => { if (method === 'GET') throw new Error('offline') }
  await deleteEvent((await db.events.get('a'))!)
  expect(await titles()).toEqual([])
})

test('a new alert keeps the event’s emails', async () => {
  google.set('a', timed('a', at, { useDefault: false, overrides: [{ method: 'email', minutes: 60 }, { method: 'popup', minutes: 10 }] }))
  await refreshEvents()
  const event = (await db.events.get('a'))!
  await updateEvent(event, { title: event.title, description: event.description, start: event.start, alert: 5 })
  expect(google.get('a')!.reminders).toEqual({ useDefault: false, overrides: [{ method: 'email', minutes: 60 }, { method: 'popup', minutes: 5 }] })
})

test('an all-day event keeps its days across a clock change', async () => {
  const day = (month: number, date: number) => new Date(2027, month, date).getTime()
  for (const start of [day(2, 14), day(2, 28), day(9, 31), day(10, 7), day(5, 1)]) {
    const next = new Date(start)
    next.setDate(next.getDate() + 1)
    const event = { id: 'a', title: 'a', description: '', start, end: next.getTime(), allDay: true, alerts: [], link: '' }
    google.set('a', timed('a', start))
    await updateEvent(event, { title: 'a', description: '', start: day(6, 10), alert: 'keep' })
    expect(google.get('a')).toMatchObject({ start: { date: '2027-07-10' }, end: { date: '2027-07-11' } })
  }
})

test('a postponed all-day alert comes back once its event is out of the list', async () => {
  const day = new Date(Date.now() - 3 * 24 * HOUR)
  const date = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  google.set('bill', { ...timed('bill', 0, popup()), start: { date: date(day) }, end: { date: date(new Date(day.getTime() + 24 * HOUR)) } })
  await refreshEvents()
  const [alert] = await listEventAlerts()
  await snoozeAlert(alert.key, at)
  listed = () => false // a new month
  await refreshEvents()
  expect(await listEventAlerts()).toMatchObject([{ title: 'bill', dueAt: at }])
  // Deleted in Google: no alert for it anymore
  google.get('bill')!.status = 'cancelled'
  await refreshEvents()
  expect(await listEventAlerts()).toEqual([])
})

test('postponing: the earlier alert is done before the moved event shows, and only if it moved', async () => {
  // Alerts 1 h and 30 min before; the second one is postponed by 1 h
  const start = Math.ceil(Date.now() / 60_000) * 60_000 + 25 * 60_000
  google.set('a', timed('a', start, popup(60, 30, 0)))
  await refreshEvents()
  const key = `event:a@${start - 30 * 60_000}`
  const until = start - 30 * 60_000 + HOUR
  before = (method) => { if (method === 'PATCH') throw new Error('offline') }
  await snoozeAlert(key, until)
  // Not moved: its other alerts still ring
  expect((await listEventAlerts()).map((a) => a.at)).toEqual([start - HOUR, start, start - 30 * 60_000])
  expect((await listEventAlerts()).find((a) => a.key === key)).toMatchObject({ dueAt: until, notMoved: true })
  let marksAtReload: number | undefined
  before = async (method) => { if (method === 'GET' && asked.at(-2)?.startsWith('PATCH')) marksAtReload = await db.alertMarks.filter((mark) => !!mark.doneAt).count() }
  await snoozeAlert(key, until)
  expect(marksAtReload).toBe(1)
  expect((await listEventAlerts()).map((a) => a.at)).toEqual([until, start + HOUR])
})
