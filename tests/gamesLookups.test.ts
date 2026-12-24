import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Prices, the sale guess, HowLongToBeat and the Steam profile when an answer comes twice, late, cut
// halfway or not at all: nothing known is lost, nothing is asked twice at once.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text, plural: (_: number, one: string) => one, currentLanguage: () => 'en', locale: () => 'en', decimal: String }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
vi.mock('../src/dropbox', () => ({ isConnected: () => false }))
vi.mock('../src/autoSync', () => ({ caughtUp: async () => true, syncAndWait: async () => {}, getStatus: () => ({ lastSuccessAt: null }), subscribe: () => () => {} }))

let asked: { path: string; body: Record<string, unknown> }[] = []
let answer: (path: string, body: Record<string, unknown>) => Response | Promise<Response> = () => new Response('{}')
vi.mock('../src/igdb', () => ({
  loadConnection: async () => ({ url: 'x', password: 'x' }),
  isComplete: () => true,
  steamFields: () => '',
  findSteam: (game: { id: number }) => ({ kind: 'app', id: game.id * 10 }),
  igdb: async (_: string, query: string) => query.match(/id = \(([\d,]+)\)/)![1].split(',').map((id) => ({ id: Number(id) })),
  igdbProxyFetch: async (path: string, text: string) => {
    const body = JSON.parse(text)
    asked.push({ path, body })
    return answer(path, body)
  },
}))

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) })
// (the pause between two HowLongToBeat games: 10 ms here)
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: (run: () => void, ms: number) => setTimeout(run, Math.min(ms, 10)), clearTimeout }))

const { db } = await import('../src/db')
const prices = await import('../src/prices')
const sales = await import('../src/saleGuess')
const playtimes = await import('../src/playtimes')
const steam = await import('../src/steam')
type Game = Parameters<typeof db.games.put>[0]

const game = (n: number, change: Partial<Game> = {}): Game => ({
  id: `igdb-${n}`, igdbId: n, name: `Test ${n}`, platforms: [], status: 'tobuy', note: '', review: '', liked: false, priority: false,
  createdAt: 1, statusAt: 1, updatedAt: 1, deleted: false, ...change,
} as Game)
const priced = (_: string, body: Record<string, unknown>) =>
  Response.json(Object.fromEntries((body.steamIds as number[] ?? []).map((id) => [id, { steam: { final: 500, initial: 500, discount: 0 }, deals: null }])))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const askedFor = (path: string) => asked.filter((a) => a.path === path)

beforeEach(async () => {
  await Promise.all([db.games.clear(), db.settings.clear(), db.playtimes.clear()])
  asked = []
  answer = () => new Response('{}')
})

test('the list asked twice at once (start-up and Games opening): one lookup', async () => {
  await db.games.bulkPut([game(1), game(2)])
  answer = async (path, body) => (await wait(20), path === 'prices' ? priced(path, body) : Response.json({ bigSales: [], history: null }))
  await Promise.all([prices.loadListPrices(), prices.loadListPrices()])
  expect(askedFor('prices')).toHaveLength(1)
})

test('a game added since: only its price is asked', async () => {
  await db.games.bulkPut([game(11), game(12)])
  answer = (path, body) => (path === 'prices' ? priced(path, body) : Response.json({ bigSales: [], history: null }))
  await prices.loadListPrices()
  await db.games.put(game(13))
  await prices.loadNewPrices()
  await prices.loadNewPrices()
  expect(askedFor('prices').map((a) => a.body.steamIds)).toEqual([[110, 120], [130]])
})

test('new games whose lookup failed: not asked again at every sync', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await db.games.put(game(14))
  answer = () => new Response('', { status: 502 })
  await prices.loadNewPrices()
  await prices.loadNewPrices()
  expect(askedFor('prices')).toHaveLength(1)
})

test('the sale guess is asked again after a day, the old answer kept if that fails', async () => {
  const of = [{ steamUrl: 'https://store.steampowered.com/app/999/', steam: null, deals: null }]
  const askedHere = () => askedFor('sales').filter((a) => a.body.steamId === 999)
  answer = () => Response.json({ bigSales: [], history: [] })
  await sales.loadSalesAhead(of)
  await sales.loadSalesAhead(of)
  expect(askedHere()).toHaveLength(1)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 25 * 3_600_000)
  answer = () => new Response('', { status: 502 })
  await sales.loadSalesAhead(of)
  expect(askedHere()).toHaveLength(2)
  expect(await sales.loadSales(999)).toEqual({ bigSales: [], history: [] })
  clock.mockRestore()
})

test('HowLongToBeat: an answer cut halfway doesn’t erase the times known', async () => {
  await db.games.put(game(21))
  const row = { id: 'igdb-21', hltbId: 5, main: 100, plus: 0, full: 0, checkedAt: 1 }
  await db.playtimes.put(row)
  answer = () => new Response('{"id": 5, "ma')
  void playtimes.refreshPlaytimes()
  await wait(60)
  expect(await db.playtimes.get('igdb-21')).toEqual(row)
  await wait(60) // its pause, so the next test starts clean
})

test('HowLongToBeat: a pasted page that’s gone isn’t asked again at every sync', async () => {
  await db.games.put(game(22, { hltbId: 77 }))
  answer = () => Response.json({ id: null })
  void playtimes.refreshPlaytimes()
  await wait(150)
  void playtimes.refreshPlaytimes()
  await wait(60)
  expect(askedFor('playtime')).toHaveLength(1)
})

test('Steam: an answer that isn’t one keeps the account, and isn’t "private"', async () => {
  await steam.saveSteamProfile({ link: 'me', steamId: '1', name: 'Me' })
  answer = () => new Response('<html>Sign in to this Wi-Fi</html>')
  await expect(steam.connectSteam('me')).rejects.toThrow()
  await expect(steam.ownedGames('1')).rejects.toThrow()
  expect(await steam.loadSteamProfile()).toEqual({ link: 'me', steamId: '1', name: 'Me' })
})

test('Steam: a profile whose check never finished is found when needed', async () => {
  await steam.saveSteamProfile({ link: 'me' })
  await db.games.put(game(31, { status: 'playing' }))
  answer = (path) =>
    Response.json(path === 'steam/profile' ? { steamId: '7', name: 'Me', games: 1 } : path === 'steam/owned' ? { games: [{ appId: 310, name: 'Test', minutes: 90 }] } : {})
  expect(await steam.updateSteamStats()).toBe('done')
  expect(await steam.loadSteamProfile()).toEqual({ link: 'me', steamId: '7', name: 'Me' })
  expect((await db.games.get('igdb-31'))!.steamStats).toEqual({ minutes: 90 })
})
