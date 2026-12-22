import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// The price alert check (priceWatch.ts checkWatches) with fake prices: it must only mark the
// watch it checked, and editions that can't be looked up must not hold back the game's own alert.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
vi.mock('../src/igdb', () => ({ loadConnection: async () => ({ url: 'x', password: 'x' }), isComplete: () => true }))
let alerts: string[] = [] // the events made
vi.mock('../src/google', () => ({ isConnected: () => true }))
vi.mock('../src/calendarEvents', () => ({ savePriceAlertEvent: async (alert: { id: string }) => void alerts.push(alert.id) }))
let syncs = 0
let onSync: () => Promise<void> = async () => {} // what the sync before an alert brings
vi.mock('../src/autoSync', () => ({ syncAndWait: async () => { syncs++; await onSync() } }))
vi.mock('../src/games', () => ({ gameId: (igdbId: number) => `igdb-${igdbId}` }))

// Steam at 5 €; beforeLookup runs while the lookup "waits for the network"
let beforeLookup: () => Promise<void> = async () => {}
vi.mock('../src/prices', () => ({
  formatEuros: (cents: number) => `${cents / 100} €`,
  lookupsAsked: () => 0,
  gamePrices: async (ids: number[]) => {
    await beforeLookup()
    return new Map(ids.map((id) => [id, { steamUrl: '', steam: { final: 500, initial: 1000, discount: 50 }, deals: null }]))
  },
}))
let editionsFail = false
const editionPrice = { steamUrl: '', steam: { final: 500, initial: 1000, discount: 50 }, deals: null }
vi.mock('../src/editions', () => ({
  gameEditions: async () => {
    if (editionsFail) throw new Error('proxy down')
    return new Map([[1, [{ kind: 'sub', id: 7, name: 'Deluxe', prices: editionPrice }]]])
  },
}))

;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { db, setGameStatus, updateGame } = await import('../src/db')
const { checkWatches, ignoreAlertKey, notCheapEnough } = await import('../src/priceWatch')
type Game = Parameters<typeof db.games.put>[0]

const ID = 'igdb-1'
const game = (change: Partial<Game> = {}): Game => ({
  id: ID, igdbId: 1, name: 'Test', platforms: [], status: 'tobuy', note: '', review: '', liked: false, priority: false,
  createdAt: 1, statusAt: 1, updatedAt: 1, deleted: false, watch: { when: 'price', target: 1000, setAt: 1 }, ...change,
} as Game)

beforeEach(async () => {
  await db.games.clear()
  beforeLookup = async () => {}
  editionsFail = false
  alerts = []
  syncs = 0
  onSync = async () => {}
})

test('a reached price marks the watch', async () => {
  await db.games.put(game())
  expect(await checkWatches()).toBe(true)
  const watch = (await db.games.get(ID))!.watch!
  expect(watch.firedPrice).toBe(500)
  expect(watch.target).toBe(1000)
})

test('a watch changed during the lookup is kept as changed', async () => {
  await db.games.put(game())
  beforeLookup = () => updateGame(ID, { watch: { when: 'price', target: 300, setAt: 2 } })
  await checkWatches()
  expect((await db.games.get(ID))!.watch).toEqual({ when: 'price', target: 300, setAt: 2 })
})

test('a watch dropped during the lookup (moved to Not started) stays gone', async () => {
  await db.games.put(game())
  beforeLookup = () => setGameStatus(ID, 'upnext')
  await checkWatches()
  expect((await db.games.get(ID))!.watch).toBeUndefined()
})

test('what the other device did meanwhile keeps the alert quiet', async () => {
  const other: Record<string, Partial<Game>> = {
    alerted: { watch: { when: 'price', target: 1000, setAt: 1, firedAt: 5, firedPrice: 500 } },
    changed: { watch: { when: 'price', target: 300, setAt: 2 } },
    'pre-ordered': { status: 'waiting', preordered: true },
    removed: { deleted: true },
  }
  for (const [what, change] of Object.entries(other)) {
    await db.games.put(game())
    let brought = game()
    onSync = async () => {
      brought = game({ ...change, updatedAt: 9 })
      await db.games.put(brought)
    }
    await checkWatches()
    expect(alerts, what).toEqual([])
    expect(await db.games.get(ID), what).toEqual(brought)
  }
})

test('the game and an edition alert once each, after one sync', async () => {
  await db.games.put(game({ editionWatches: [{ kind: 'sub', id: 7, name: 'Deluxe', when: 'price', target: 600, setAt: 3 }] }))
  await checkWatches()
  await checkWatches()
  expect(alerts).toEqual(['price1t1', 'price1t3e7'])
  expect(syncs).toBe(1)
  expect((await db.games.get(ID))!.editionWatches![0].firedPrice).toBe(500)
})

test('no reached price: no sync', async () => {
  await db.games.put(game({ watch: { when: 'price', target: 100, setAt: 1 } }))
  await checkWatches()
  expect(syncs).toBe(0)
})

test('editions failing still lets the game alert, and the check counts as failed', async () => {
  await db.games.put(game({ editionWatches: [{ kind: 'sub', id: 7, name: 'Deluxe', when: 'low', setAt: 1 }] }))
  editionsFail = true
  expect(await checkWatches()).toBe(false)
  expect((await db.games.get(ID))!.watch!.firedPrice).toBe(500)
})

// "Not cheap enough" on an alert: the target goes just under the alerted price, again on the next
// alert; only the watch that alerted ("price<IGDB id>t<setAt>")
test('Not cheap enough: target just under the alerted price, a lowest-ever watch too', async () => {
  await db.games.put(game({ watch: { when: 'low', setAt: 1, firedAt: 5, firedPrice: 749, ignoredKeys: [300] } }))
  await notCheapEnough('price1t1')
  const watch = (await db.games.get(ID))!.watch!
  expect(watch).toMatchObject({ when: 'price', target: 748, ignoredKeys: [300] })
  expect(watch.firedAt).toBeUndefined()
  expect(watch.setAt).toBeGreaterThan(1)
  // The next alert, clicked again: lower again
  await updateGame(ID, { watch: { ...watch, firedAt: 6, firedPrice: 500 } })
  await notCheapEnough(`price1t${watch.setAt}`)
  expect((await db.games.get(ID))!.watch!.target).toBe(499)
})

test('Not cheap enough: a changed watch, a free game and an edition', async () => {
  await db.games.put(game({
    watch: { when: 'price', target: 1000, setAt: 2, firedAt: 5, firedPrice: 0 },
    editionWatches: [{ kind: 'sub', id: 7, name: 'Deluxe', when: 'price', target: 2000, setAt: 3, firedAt: 5, firedPrice: 1500 }],
  }))
  await notCheapEnough('price1t1') // an older watch's alert: nothing
  expect((await db.games.get(ID))!.watch!.setAt).toBe(2)
  await notCheapEnough('price1t2') // free: can't go lower, stays alerted
  expect((await db.games.get(ID))!.watch).toMatchObject({ setAt: 2, firedPrice: 0 })
  await notCheapEnough('price1t3e7')
  expect((await db.games.get(ID))!.editionWatches![0]).toMatchObject({ target: 1499, firedPrice: undefined })
})

test('Wrong key still skips the alerted key price', async () => {
  await db.games.put(game({ watch: { when: 'price', target: 1000, setAt: 1, firedAt: 5, firedPrice: 620 } }))
  await ignoreAlertKey('price1t1')
  expect((await db.games.get(ID))!.watch).toMatchObject({ when: 'price', target: 1000, ignoredKeys: [620], firedAt: undefined })
})
