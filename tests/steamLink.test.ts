import { beforeEach, expect, test, vi } from 'vitest'
import { steamLink } from '../src/steamLink'

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/db', () => ({
  changed: () => {},
  db: { settings: { get: async () => ({ value: { url: 'https://proxy.test', password: 'x' } }) } },
}))

const { searchGames } = await import('../src/igdb')

test.each([
  ['https://store.steampowered.com/app/1091500/Cyberpunk_2077/', 1091500],
  ['https://store.steampowered.com/app/620', 620],
  ['  store.steampowered.com/app/620/?snr=1_7_7_151&l=french  ', 620],
  ['HTTPS://STORE.STEAMPOWERED.COM/APP/620/', 620],
  ['https://store.steampowered.com/agecheck/app/1091500/', 1091500],
  ['https://steamcommunity.com/app/620/discussions/', 620],
  ['https://s.team/a/620', 620],
  ['Look: https://store.steampowered.com/app/620/Portal_2/ 75% off', 620],
])('a game’s page: %s', (text, app) => expect(steamLink(text)).toEqual({ app }))

test.each([
  'https://store.steampowered.com/sub/5394/',
  'https://store.steampowered.com/bundle/232/Valve_Complete_Pack/',
  'https://store.steampowered.com/bundle/232/?from=/app/620/',
  'https://store.steampowered.com/',
  'https://store.steampowered.com/app/',
])('another Steam page: %s', (text) => expect(steamLink(text)).toBe('other'))

test.each(['Portal 2', 'steam', 'app/620', 'https://www.gog.com/game/portal', 'https://notstore.steampowered.com.evil.test/app/620'])(
  'an ordinary search: %s',
  (text) => expect(steamLink(text)).toBeUndefined(),
)

// ---------- The game it finds ----------

const steam = (uid: number) => ({ uid: String(uid), external_game_source: 1 })
const page = (id: number) => ({ url: `https://store.steampowered.com/app/${id}` })
const queries: string[] = []
let direct: object[] = [] // IGDB's answer by Steam id
let byPage: object[] = [] // its answer by web link

beforeEach(() => {
  queries.length = 0
  direct = []
  byPage = []
  vi.stubGlobal('fetch', async (_url: string, { body }: { body: string }) => {
    queries.push(body)
    return new Response(JSON.stringify(body.includes('where external_games.uid') ? direct : byPage), { headers: { 'Content-Type': 'application/json' } })
  })
})
const search = (id: number) => searchGames(`https://store.steampowered.com/app/${id}/Name/`, false)

test('one game, not another store’s with the same number', async () => {
  direct = [
    { id: 2, name: 'Other store', external_games: [{ uid: '620', external_game_source: 5 }] },
    { id: 1, name: 'Portal 2', game_type: 0, external_games: [steam(620)], websites: [page(620)] },
  ]
  const found = await search(620)
  expect(found.games.map((g) => g.name)).toEqual(['Portal 2'])
  expect(found.link).toBeUndefined()
  expect(queries).toHaveLength(1)
})

test('a DLC, with "Include DLCs" off', async () => {
  direct = [{ id: 1, name: 'Phantom Liberty', game_type: 2, external_games: [steam(2138330)] }]
  expect((await search(2138330)).games.map((g) => g.name)).toEqual(['Phantom Liberty'])
  expect(queries).toHaveLength(1)
})

test('no Steam id on IGDB: found by its web link', async () => {
  byPage = [{ id: 1, name: 'Battlefield 1', game_type: 0, websites: [page(1238840)] }]
  expect((await search(1238840)).games.map((g) => g.name)).toEqual(['Battlefield 1'])
})

test('only a bundle by Steam id: the game itself wins', async () => {
  direct = [{ id: 1, name: 'Bundle', game_type: 3, external_games: [steam(5)], websites: [page(5)] }]
  byPage = [
    { id: 2, name: 'Edition', game_type: 0, version_parent: 3, websites: [page(5)] },
    { id: 3, name: 'Game', game_type: 10, websites: [page(5)] },
  ]
  expect((await search(5)).games.map((g) => g.name)).toEqual(['Game'])
})

test('unknown to IGDB, and not a game’s page', async () => {
  expect(await search(7)).toMatchObject({ games: [], link: 'unknown' })
  queries.length = 0
  expect(await searchGames('https://store.steampowered.com/bundle/232/', false)).toMatchObject({ games: [], link: 'other' })
  expect(queries).toHaveLength(0)
})
