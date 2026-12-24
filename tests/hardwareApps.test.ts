import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'
import type { AppMinute, AppsReading } from '../src/hardwareApps'

// Which apps worked in each minute (hardwareApps.ts): added up, 24 hours, one encrypted row per hour.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, sealsLocalData: () => false }))
const lock = { on: false }
vi.mock('../src/appLock', () => ({ isLocked: () => lock.on }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
vi.mock('../src/hardware', () => ({ onHardwareChange: () => {} }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.stubGlobal('window', new EventTarget())

const HOUR = 500_000
const START = HOUR * 60 // a minute, on the hour
const reading = (minute: number, apps: Record<string, [number, number]>, closed: string[] = [], second = 0): AppsReading => ({
  at: (START + minute) * 60_000 + second * 1000,
  apps: Object.entries(apps).map(([file, [cpu, gpu]]) => ({ file, name: `The ${file}`, cpu, gpu, opened: START * 60_000 })),
  closed,
})

async function start() {
  vi.resetModules() // as after a restart: only what was saved is left
  const { db } = await import('../src/db')
  return { db, ...(await import('../src/hardwareApps')) }
}
let app: Awaited<ReturnType<typeof start>>
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval'] })
  vi.setSystemTime(START * 60_000)
  app = await start()
  await app.db.hardwareApps.clear()
})
const at = (minute: number) => vi.setSystemTime((START + minute) * 60_000)

test('a minute adds up its readings; idle apps go once it is over', () => {
  let list: AppMinute[] = []
  list = app.addApps(list, reading(0, { game: [30, 90], idle: [0.6, 0] }))
  const before = list
  list = app.addApps(list, reading(0, { game: [40, 80] }, [], 5))
  expect(before[0].apps.game).toEqual([30, 90, START]) // the old list stays as it was
  expect(list).toEqual([{ minute: START, reads: 2, apps: { game: [70, 170, START], idle: [0.6, 0, START] }, closed: [] }])
  list = app.addApps(list, reading(1, {}))
  expect(Object.keys(list[0].apps)).toEqual(['game'])
})

test('a closed app is told only if it was busy lately', () => {
  let list = app.addApps([], reading(0, { game: [30, 90] }))
  list = app.addApps(list, reading(5, {}, ['game', 'conhost']))
  list = app.addApps(list, reading(5, {}, ['game'], 5))
  expect(list[1].closed).toEqual(['game'])
  list = app.addApps(list, reading(20, {}, ['game']))
  expect(list[2].closed).toEqual([])
})

test('older than 24 hours goes, and what is ahead once the clock is set back', () => {
  let list = app.addApps([], reading(0, { game: [30, 90] }))
  list = app.addApps(list, reading(24 * 60 - 1, {}))
  expect(list).toHaveLength(2)
  expect(app.addApps(list, reading(24 * 60, {}))).toHaveLength(2)
  expect(app.addApps(list, reading(5, {})).map((one) => one.minute - START)).toEqual([0, 5])
})

test('nothing is saved before the PIN; then all of it, and the same minute is added up', async () => {
  app.recordApps(reading(0, { game: [30, 90] }))
  await app.saveApps(START)
  expect(await app.db.hardwareApps.count()).toBe(0)
  await app.keepHardwareApps()
  expect(await app.db.hardwareApps.toArray()).toEqual([
    { id: HOUR, minutes: [{ minute: START, reads: 1, apps: { game: [30, 90, START] }, closed: [] }], names: { game: 'The game' } },
  ])
  app = await start()
  app.recordApps(reading(0, { game: [10, 10], other: [5, 0] }, [], 30))
  await app.keepHardwareApps()
  expect(app.appsSince(0)).toEqual({
    locked: false,
    since: 0,
    minutes: [{ minute: START, reads: 2, apps: { game: [40, 100, START], other: [5, 0, START] }, closed: [] }],
    names: { game: 'The game', other: 'The other' },
  })
})

test('a save writes only the hours that changed; every restart finds the same minutes', async () => {
  await app.keepHardwareApps()
  const written: number[][] = []
  const put = app.db.hardwareApps.bulkPut.bind(app.db.hardwareApps)
  for (let m = 0; m < 200; m++) app.recordApps(reading(m, { game: [m % 50, 90] }))
  await app.saveApps(START + 199)
  app.db.hardwareApps.bulkPut = ((rows: { id: number }[]) => {
    written.push(rows.map((row) => row.id - HOUR))
    return put(rows as never)
  }) as never
  app.recordApps(reading(200, { game: [1, 1] }))
  await app.saveApps(START + 200)
  expect(written).toEqual([[0, 3]]) // the oldest one too: it loses its first minutes
  const all = app.appsSince(0)
  at(200)
  app = await start()
  await app.keepHardwareApps()
  expect(app.appsSince(0)).toEqual(all)
})

test('with the module off, a day later nothing is left on the disk', async () => {
  await app.keepHardwareApps()
  app.recordApps(reading(0, { game: [30, 90] }))
  app.recordApps(reading(70, { game: [30, 90] }))
  await app.saveApps(START + 70)
  expect(await app.db.hardwareApps.count()).toBe(2)
  await app.saveApps(START + 24 * 60 + 30) // the hourly one
  expect((await app.db.hardwareApps.toArray()).map((hour) => hour.id - HOUR)).toEqual([1])
  await app.saveApps(START + 26 * 60)
  expect(await app.db.hardwareApps.count()).toBe(0)
  expect(app.appsSince(0)).toEqual({ locked: false, since: 0, minutes: [], names: {} })
})

test('the graph gets the minutes it asks for, with their names; none while SyncR is locked', () => {
  app.recordApps(reading(0, { game: [30, 90] }))
  app.recordApps(reading(1, { other: [5, 0] }))
  expect(app.appsSince(START + 1)).toEqual({
    locked: false,
    since: START + 1,
    minutes: [{ minute: START + 1, reads: 1, apps: { other: [5, 0, START] }, closed: [] }],
    names: { other: 'The other' },
  })
  lock.on = true
  expect(app.appsSince(0)).toEqual({ locked: true })
  lock.on = false
})
