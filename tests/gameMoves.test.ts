import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Games the app moves by itself (release day, Steam) and the mark shared with the Board card: an
// edit made on the other device must win over them. Release events: one refused doesn't hold back
// the others.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text, plural: (_: number, one: string) => one, currentLanguage: () => 'en', locale: () => 'en', decimal: String }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
vi.mock('../src/dropbox', () => ({ isConnected: () => true }))
let arrives: () => Promise<void> = async () => {} // what the sync before a move brings
let syncOk = true
let syncs = 0
let syncedAt: number | null = null
let afterSync = () => {} // tells games.ts a sync has finished
vi.mock('../src/autoSync', () => ({
  caughtUp: async () => { syncs++; if (syncOk) await arrives(); return syncOk },
  syncAndWait: async () => {},
  getStatus: () => ({ lastSuccessAt: syncedAt }),
  subscribe: (listener: () => void) => { afterSync = listener; return () => {} },
}))
let steamDone = 1
vi.mock('../src/igdb', () => ({
  loadConnection: async () => ({ url: 'x', password: 'x' }),
  isComplete: () => true,
  moveOldConnection: async () => {},
  fetchGames: async () => { throw new Error('IGDB down') },
  igdbProxyFetch: async (path: string) =>
    new Response(JSON.stringify(path.endsWith('owned') ? { games: [{ appId: 10, name: 'Test', minutes: 100 }] } : { 10: { done: steamDone, total: 5 } })),
}))
vi.mock('../src/prices', () => ({ loadListPrices: async () => {}, loadNewPrices: async () => {}, knownDiscount: () => 0, steamRefs: async (ids: number[]) => new Map(ids.map((id) => [id, { kind: 'app', id: 10 }])) }))
vi.mock('../src/priceWatch', () => ({ startWatchChecks: () => () => {} })) // tested in priceWatch.test.ts
let made: string[] = []
let refusal: object = { status: 400 }
vi.mock('../src/google', () => ({
  isConnected: () => true,
  calendarErrorPasses: (e: { offline?: boolean }) => !!e.offline,
}))
vi.mock('../src/calendarEvents', () => ({
  reloadAfterChange: async () => {},
  removeReleaseEvent: async () => true,
  saveReleaseEvent: async ({ id }: { id: string }) => {
    if (id === 'game1') throw refusal
    made.push(id)
    return true
  },
}))

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) })
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval })) // changed() sends an event

const { db, matchGamePriorities, setGameStatus, updateGame } = await import('../src/db')
const { moveReleased, startGameChecks, syncReleaseEvents } = await import('../src/games')
const { followSteam, updateSteamStats } = await import('../src/steam')
type Game = Parameters<typeof db.games.put>[0]
type Card = Parameters<typeof db.cards.put>[0]

const ID = 'igdb-1'
const DAY = 86_400_000
const game = (change: Partial<Game> = {}): Game => ({
  id: ID, igdbId: 1, name: 'Test', platforms: [], status: 'waiting', note: '', review: '', liked: false, priority: false,
  createdAt: 1, statusAt: 1, updatedAt: 1, deleted: false, releaseDate: Date.now() - DAY, ...change,
} as Game)
const now = async () => (await db.games.get(ID))!

beforeEach(async () => {
  await Promise.all([db.games.clear(), db.cards.clear(), db.settings.clear(), db.events.clear()])
  await db.settings.bulkPut([
    { name: 'steam-profile', value: { link: 'x', steamId: '1' }, updatedAt: 1 },
    { name: 'steam-follow', value: true, updatedAt: 1 },
  ])
  arrives = async () => {}
  syncOk = true
  syncs = 0
  steamDone = 1
  made = []
})

test('release day: moved, but never over the other device’s edit', async () => {
  await db.games.put(game())
  await moveReleased()
  expect(await now()).toMatchObject({ status: 'tobuy', movedBy: 'released' })

  await db.games.put(game())
  arrives = async () => void (await db.games.put(game({ status: 'playing', note: 'phone', updatedAt: 9 })))
  await moveReleased()
  expect(await now()).toMatchObject({ status: 'playing', note: 'phone', updatedAt: 9 })
})

test('release day: waits for the next check when the sync fails, no sync when nothing is due', async () => {
  await db.games.put(game())
  syncOk = false
  await moveReleased()
  expect(await now()).toEqual(expect.objectContaining({ status: 'waiting', updatedAt: 1 }))
  await db.games.put(game({ releaseDate: Date.now() + 5 * DAY }))
  syncs = 0
  await moveReleased()
  expect(syncs).toBe(0)
})

test('Steam: bought and started games move, unless the other device moved them', async () => {
  await db.games.put(game({ status: 'tobuy' }))
  await followSteam(true)
  expect(await now()).toMatchObject({ status: 'upnext', movedBy: 'bought', upNextMinutes: 100 })

  await db.games.put(game({ status: 'upnext', upNextMinutes: 10 }))
  await followSteam(true)
  expect(await now()).toMatchObject({ status: 'playing', movedBy: 'started' })

  // First seen in Not started: only its minutes are noted
  await db.games.put(game({ status: 'upnext' }))
  syncs = 0
  await followSteam(true)
  expect(await now()).toMatchObject({ status: 'upnext', upNextMinutes: 100, updatedAt: 1 })
  expect(syncs).toBe(0)

  for (const change of [{ status: 'library' as const }, { deleted: true }, { statusAt: 5 }]) {
    await db.games.put(game({ status: 'tobuy' }))
    arrives = async () => void (await db.games.put(game({ status: 'tobuy', ...change, updatedAt: 9 })))
    await followSteam(true)
    expect(await now()).toMatchObject({ ...change, updatedAt: 9 })
  }
})

test('Steam: a game put back in To buy by hand stays there', async () => {
  await db.games.put(game({ status: 'tobuy' }))
  await followSteam(true)
  await setGameStatus(ID, 'tobuy')
  await followSteam(true)
  expect((await now()).status).toBe('tobuy')
})

test('after a sync, IGDB down doesn’t hold back the release events', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await db.games.put(game({ id: 'igdb-3', igdbId: 3, releaseDate: Date.now() + 9 * DAY }))
  const stop = startGameChecks()
  syncedAt = 1
  afterSync()
  await vi.waitFor(() => expect(made).toEqual(['game3']))
  stop!()
})

test('100% on Steam ticks Completed once', async () => {
  steamDone = 5
  await db.games.put(game({ status: 'playing' }))
  await updateSteamStats()
  expect(await now()).toMatchObject({ completed: true, steamStats: { done: 5, total: 5 } })
  // Unticked on the other device, which had seen the 100% already: stays off
  await db.games.put(game({ status: 'playing' }))
  arrives = async () => void (await db.games.put(game({ status: 'playing', completed: false, steamStats: { minutes: 100, done: 5, total: 5 }, updatedAt: 9 })))
  await updateSteamStats()
  expect(await now()).toMatchObject({ completed: false, updatedAt: 9 })
})

test('a game and its card: the newest mark wins', async () => {
  const card = (change: Partial<Card>) => ({ id: 'c', content: null, text: '', order: 1, createdAt: 1, deleted: false, game: { id: ID, name: 'Test' }, ...change } as Card)
  const match = async (g: [boolean, number], c: [boolean, number]) => {
    await db.games.put(game({ priority: g[0], updatedAt: g[1] }))
    await db.cards.put(card({ priority: c[0], updatedAt: c[1] }))
    await matchGamePriorities()
    return [(await now()).priority, (await db.cards.get('c'))!.priority]
  }
  expect(await match([false, 9], [true, 1])).toEqual([false, false])
  expect(await match([true, 1], [false, 9])).toEqual([false, false])
  expect(await match([true, 9], [false, 1])).toEqual([true, true])
  expect(await match([false, 5], [true, 5])).toEqual([true, true])
})

test('release events: a refused one doesn’t hold back the others, offline stops them', async () => {
  const later = Date.now() + 9 * DAY
  await db.games.bulkPut([game({ releaseDate: later }), game({ id: 'igdb-2', igdbId: 2, releaseDate: later })])
  await syncReleaseEvents()
  expect(made).toEqual(['game2'])
  await updateGame('igdb-2', { name: 'Renamed' })
  refusal = { offline: true }
  await expect(syncReleaseEvents()).rejects.toEqual({ offline: true })
})
