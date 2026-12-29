import { beforeEach, expect, test, vi } from 'vitest'
import type { JSONContent } from '@tiptap/react'

// The open video's saved moments for the player's menu (playerMoments.ts): which ones are found, and
// that nothing is sent while SyncR is locked or once the window is closed.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, locale: () => 'en' }))
vi.mock('../src/appearance', () => ({ grayColors: () => ({}) }))
let locked = false
let lockChanged = () => {}
vi.mock('../src/appLock', () => ({ isLocked: () => locked, onLockChange: (listener: () => void) => void (lockChanged = listener) }))
let rows: { notes: object[]; cards: object[] } = { notes: [], cards: [] }
let here: string[] = [] // the pictures that have synced
let readable = Promise.resolve() // the notes can be read from then on
let getPicture = async (_id: string): Promise<undefined> => undefined
vi.mock('../src/db', () => ({ db: { notes: { toArray: async () => (await readable, rows.notes) }, cards: { toArray: async () => rows.cards }, attachments: { get: (id: string) => getPicture(id), where: () => ({ anyOf: (ids: string[]) => ({ primaryKeys: async () => ids.filter((id) => here.includes(id)) }) }) } } }))
// A saved note: changed() reads again, as Dexie does
let changed = async () => {}
let reading = false
vi.mock('dexie', () => ({
  liveQuery: (read: () => Promise<unknown>) => ({
    subscribe: ({ next }: { next: (value: unknown) => void }) => {
      reading = true
      changed = async () => {
        if (reading) next(await read())
        await new Promise((done) => setTimeout(done))
      }
      void changed()
      return { unsubscribe: () => void (reading = false) }
    },
  }),
}))
const sent: { video: string; count: number; list: { items: { at: number; words: string; time: string; picture: string | null }[] } }[] = []
let windowOpen = true
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (_: string, args: (typeof sent)[number]) => {
    sent.push(args)
    return windowOpen
  },
}))

const { momentsIn, watchMoments } = await import('../src/playerMoments')

const words = (text: string): JSONContent => ({ type: 'paragraph', ...(text && { content: [{ type: 'text', text }] }) })
const moment = (at: number, ...lines: string[]): JSONContent => ({ type: 'videoMoment', attrs: { at, image: null, picture: null }, content: lines.map(words) })
const card = (video: string, ...content: JSONContent[]): JSONContent => ({ type: 'videoMoments', attrs: { video, title: 'T' }, content })
const doc = (...content: JSONContent[]): JSONContent => ({ type: 'doc', content })
const settle = () => new Promise((done) => setTimeout(done, 5))

beforeEach(() => {
  locked = false
  windowOpen = true
  sent.length = 0
  here = []
  getPicture = async () => undefined
  rows = { notes: [], cards: [] }
})

test('finds the moments of that video only, in every note, inside sections too, by time', () => {
  const section = { type: 'details', content: [{ type: 'detailsContent', content: [card('twitch-1', moment(50, 'in a section'))] }] }
  const found = momentsIn([doc(words('x'), card('twitch-1', moment(90, 'last'), moment(10, 'first'))), doc(section, card('youtube-1', moment(1, 'other'))), null, undefined], 'twitch-1')
  expect(found.map((one) => [one.at, one.words])).toEqual([[10, 'first'], [50, 'in a section'], [90, 'last']])
})

test('several lines are one, no words is empty', () => {
  const broken = { type: 'videoMoment', attrs: { at: 2 }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] }] }
  expect(momentsIn([doc(card('v', moment(1, 'one', '', 'two'), broken, moment(3, '')))], 'v').map((one) => one.words)).toEqual(['one two', 'a b', ''])
})

test('a card copied to another note counts once, the same second with other words twice', () => {
  expect(momentsIn([doc(card('v', moment(1, 'a'))), doc(card('v', moment(1, 'a'), moment(1, 'b')))], 'v')).toHaveLength(2)
})

test('deleted Board cards and conflict copies are left out', async () => {
  rows.notes = [{ content: doc(card('v', moment(1, 'note'))) }, { content: doc(card('v', moment(2, 'copy'))), conflictOf: 'n' }]
  rows.cards = [{ content: doc(card('v', moment(3, 'board'))), deleted: false }, { content: doc(card('v', moment(4, 'gone'))), deleted: true }]
  watchMoments('v')
  await settle()
  expect(sent.at(-1)).toMatchObject({ video: 'v', count: 2 })
  expect(sent.at(-1)!.list.items.map((one) => one.words)).toEqual(['note', 'board'])
})

test('told again only when the moments change', async () => {
  watchMoments('v')
  await settle()
  expect(sent.map((one) => one.count)).toEqual([0])
  await changed()
  expect(sent).toHaveLength(1)
  rows.notes = [{ content: doc(card('v', moment(5, 'new'))) }]
  await changed()
  await settle()
  expect(sent.map((one) => one.count)).toEqual([0, 1])
})

test('locked: none is sent, all again once unlocked', async () => {
  rows.notes = [{ content: doc(card('v', moment(5, 'private'))) }]
  watchMoments('v')
  await settle()
  locked = true
  lockChanged()
  await settle()
  expect(sent.at(-1)!.count).toBe(0)
  expect(JSON.stringify(sent.at(-1))).not.toContain('private')
  locked = false
  lockChanged()
  await settle()
  expect(sent.at(-1)!.count).toBe(1)
})

test('the window closed: the notes are not read any more', async () => {
  watchMoments('v')
  await settle()
  windowOpen = false
  rows.notes = [{ content: doc(card('v', moment(5, 'new'))) }]
  await changed()
  await settle()
  expect(reading).toBe(false)
})

const withPicture = (at: number, image: string): JSONContent => ({ ...moment(at, 'a'), attrs: { at, image, picture: null } })

test('a picture that syncs after its note: the list is sent again', async () => {
  rows.notes = [{ content: doc(card('v', withPicture(5, 'shot'))) }]
  watchMoments('v')
  await settle()
  expect(sent).toHaveLength(1)
  here = ['another'] // not one of these moments
  await changed()
  expect(sent).toHaveLength(1)
  here = ['shot']
  await changed()
  await settle()
  expect(sent).toHaveLength(2)
})

test('another video opened: what was still being made for the last one is never sent', async () => {
  let made = () => {}
  getPicture = () => new Promise((done) => (made = () => done(undefined)))
  rows.notes = [{ content: doc(card('one', withPicture(5, 'shot')), card('two', moment(1, 'x'))) }]
  watchMoments('one')
  await settle()
  expect(sent).toHaveLength(0)
  let read = () => {}
  readable = new Promise((done) => (read = done))
  watchMoments('two')
  windowOpen = false // the last one's answer would end the new one
  made()
  await settle()
  expect(sent).toHaveLength(0)
  windowOpen = true
  read()
  await settle()
  expect(sent.map((one) => one.video)).toEqual(['two'])
  expect(reading).toBe(true)
})
