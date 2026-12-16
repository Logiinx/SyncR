import { expect, test, vi } from 'vitest'

// Price charts and sale lines asked ahead for To buy and Upcoming games (saleGuess.ts, user
// 2026-12-16): one game at a time (each costs IsThereAnyDeal two requests), a game asked once is
// never asked again, and a second call waits for the first to end.

const env = vi.hoisted(() => ({ asked: [] as number[], running: 0, most: 0 }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/igdb', () => ({
  isComplete: () => true,
  loadConnection: async () => ({}),
  igdbProxyFetch: async (_path: string, body: string) => {
    env.asked.push(JSON.parse(body).steamId)
    env.most = Math.max(env.most, ++env.running)
    await new Promise((resolve) => setTimeout(resolve, 10))
    env.running--
    return { ok: true, json: async () => ({ bigSales: [], history: [] }) }
  },
}))

vi.useFakeTimers()
const { loadSalesAhead } = await import('../src/saleGuess')

const prices = (appId: number) => ({ steamUrl: `https://store.steampowered.com/app/${appId}/x/`, steam: null, deals: null })

test('one at a time, each game once, a second call after the first', async () => {
  const first = loadSalesAhead([prices(1), prices(2), prices(1), { ...prices(0), steamUrl: 'https://store.steampowered.com/sub/5/' }])
  const second = loadSalesAhead([prices(2), prices(3)])
  await vi.runAllTimersAsync()
  await Promise.all([first, second])
  expect(env.asked).toEqual([1, 2, 3]) // a package (sub/) has no history: skipped
  expect(env.most).toBe(1)
})
