import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// Whether a moments card's video is gone from its site (momentsGone.ts): only a clear answer
// changes a card, and the Worker is asked once a day at most.

let answer: () => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>
const asked: { platform: string; ids: string[] }[] = []
vi.mock('../src/igdb', () => ({
  igdbProxyFetch: (_path: string, body: string) => {
    asked.push(JSON.parse(body))
    return answer()
  },
}))
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) })

const existing = (...ids: string[]) => async () => ({ ok: true, json: async () => ({ existing: ids }) })
const HOUR = 60 * 60 * 1000
let gone: typeof import('../src/momentsGone')

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 26) })
  vi.resetModules()
  stored.clear()
  asked.length = 0
  answer = existing()
  gone = await import('../src/momentsGone')
})
afterEach(() => void vi.useRealTimers())

const show = async (...videos: string[]) => {
  videos.forEach((video) => gone.askVideoGone(video))
  await vi.advanceTimersByTimeAsync(300)
}

test('a video the site no longer has is gone, the others stay', async () => {
  answer = existing('2')
  const told: string[] = []
  gone.onVideoGone('twitch-1', () => told.push('1'))
  gone.onVideoGone('twitch-2', () => told.push('2'))
  await show('twitch-1', 'twitch-2')
  expect([gone.isVideoGone('twitch-1'), gone.isVideoGone('twitch-2')]).toEqual([true, false])
  expect(told).toEqual(['1'])
})

test('the cards of a note are asked together, one request per site', async () => {
  await show('twitch-1', 'youtube-a-b_c', 'twitch-2', 'twitch-1', '', 'other-3')
  expect(asked).toEqual([{ platform: 'twitch', ids: ['1', '2'] }, { platform: 'youtube', ids: ['a-b_c'] }])
})

test('asked again after a day, not before', async () => {
  await show('twitch-1')
  await vi.advanceTimersByTimeAsync(23 * HOUR)
  await show('twitch-1')
  expect(asked).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(HOUR)
  await show('twitch-1')
  expect(asked).toHaveLength(2)
})

test('back on its site (private for a while): the card plays again', async () => {
  await show('youtube-abcdef')
  expect(gone.isVideoGone('youtube-abcdef')).toBe(true)
  answer = existing('abcdef')
  const told = vi.fn()
  gone.onVideoGone('youtube-abcdef', told)
  await vi.advanceTimersByTimeAsync(25 * HOUR)
  await show('youtube-abcdef')
  expect(gone.isVideoGone('youtube-abcdef')).toBe(false)
  expect(told).toHaveBeenCalledOnce()
})

test.each([
  ['offline', async () => { throw new Error('offline') }],
  ['refused', async () => ({ ok: false, status: 403, json: async () => ({}) })],
  ['not a list', async () => ({ ok: true, json: async () => ({}) })],
])('no clear answer (%s) changes nothing, asked again after 5 minutes', async (_, bad) => {
  answer = bad
  await show('twitch-1')
  await show('twitch-1')
  expect(gone.isVideoGone('twitch-1')).toBe(false)
  expect(asked).toHaveLength(1)
  answer = existing()
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
  await show('twitch-1')
  expect(gone.isVideoGone('twitch-1')).toBe(true)
})

test('a card that went away is no longer told', async () => {
  const told = vi.fn()
  gone.onVideoGone('twitch-1', told)()
  await show('twitch-1')
  expect(told).not.toHaveBeenCalled()
})
