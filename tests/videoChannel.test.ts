import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// A channel's latest videos (videoChannel.ts) with a fake Worker: no Shorts, pages further back,
// an error, and adding one then undoing it.

vi.mock('../src/i18n', () => ({ t: (text: string, values?: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key) => values?.[key] ?? key) }))
// The page's hook read directly
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
vi.mock('../src/localState', () => ({ read: (_: string, fallback: unknown) => fallback, write: () => {}, useLocalState: () => [false, () => {}] }))
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: () => {}, removeVideoAlerts: () => {} }))

vi.stubGlobal('window', new EventTarget()) // a change saved tells the sync through it

type Listed = { id: string; kind: string; live?: boolean; upcoming?: boolean }
const DAY = 86_400_000
const START = Date.parse('2026-12-01T12:00:00Z')
let uploads: Listed[] = [] // newest first, one a day
let asked: { back?: string }[] = []
let failing = false
vi.mock('../src/igdb', () => ({
  isComplete: () => true,
  useConnection: () => null,
  // Like the Worker: whole pages of 50, until one ends before "back"
  igdbProxyFetch: async (_: string, body: string) => {
    const request = JSON.parse(body)
    asked.push(request)
    if (failing) return new Response(JSON.stringify({ error: 'quotaExceeded' }), { status: 502 })
    const all = uploads.map((video, i) => ({ live: false, title: video.id, url: `https://example.com/${video.id}`, thumbnail: null, duration: 60, ...video, published: new Date(START - i * DAY).toISOString() }))
    let end = 50
    while (request.back && end < all.length && Date.parse(all[end - 1].published) >= Date.parse(request.back)) end += 50
    return new Response(JSON.stringify({ videos: all.slice(0, end) }))
  },
}))

const { hideChannel, isLive, showChannel, showOlder, shownInLatest, useShownChannel } = await import('../src/videoChannel')
const { addLatest } = await import('../src/video')
const { db } = await import('../src/db')

const many = (n: number, kind = 'video'): Listed[] => Array.from({ length: n }, (_, i) => ({ id: `${kind}${i}`, kind }))
const loaded = () => vi.waitFor(() => { const { latest } = useShownChannel(); if (latest.loading || (!latest.videos && !latest.error)) throw new Error('loading'); return latest })
let channelNumber = 0
const channel = () => ({ platform: 'youtube' as const, channelId: `UC${++channelNumber}`, name: 'Somebody', icon: 'https://example.com/a.png' })

beforeEach(async () => {
  hideChannel()
  asked = []
  failing = false
  await Promise.all([db.videoMarks.clear(), db.addedVideos.clear()])
})

test('no Shorts nor announced videos; Twitch: streams only', () => {
  const video = (changes: object) => ({ id: 'a', kind: 'video', title: '', url: '', thumbnail: null, published: '', duration: 1, live: false, ...changes })
  expect(shownInLatest('youtube', video({}))).toBe(true)
  expect(shownInLatest('youtube', video({ live: true, upcoming: false }))).toBe(true)
  expect(shownInLatest('youtube', video({ kind: 'short' }))).toBe(false)
  expect(shownInLatest('youtube', video({ live: true, upcoming: true }))).toBe(false)
  expect(shownInLatest('twitch', video({ kind: 'archive' }))).toBe(true)
  expect(shownInLatest('twitch', video({ kind: 'highlight' }))).toBe(false)
})

test('one page first, one more each time, until the end', async () => {
  uploads = many(120)
  showChannel(channel(), null)
  expect((await loaded()).videos).toHaveLength(50)
  expect(asked).toHaveLength(1)
  showOlder()
  expect((await loaded()).videos).toHaveLength(100)
  showOlder()
  expect(await loaded()).toMatchObject({ ended: false, videos: { length: 120 } })
  showOlder()
  expect(await loaded()).toMatchObject({ ended: true, videos: { length: 120 } })
})

test('a page full of Shorts: goes on by itself', async () => {
  uploads = [...many(60, 'short'), ...many(40)]
  showChannel(channel(), null)
  expect((await loaded()).videos).toHaveLength(100)
  expect(asked).toHaveLength(2)
})

test('a small channel has nothing older', async () => {
  uploads = many(3)
  showChannel(channel(), null)
  expect(await loaded()).toMatchObject({ ended: true, videos: { length: 3 } })
})

test('a failed ask says why, and what was there stays', async () => {
  uploads = many(80)
  showChannel(channel(), null)
  await loaded()
  failing = true
  showOlder()
  expect(await loaded()).toMatchObject({ error: expect.stringContaining('quotaExceeded'), videos: { length: 50 } })
})

test('live by the name: a stream started, on both sites; not an announced one', async () => {
  const live = async (platform: 'youtube' | 'twitch', changes: object) => {
    const one = { ...channel(), platform }
    uploads = [{ id: 'l1', kind: platform === 'twitch' ? 'archive' : 'video', live: true, ...changes } as Listed]
    showChannel(one, null)
    await loaded()
    return isLive(one)
  }
  expect(await live('twitch', {})).toBe(true)
  expect(await live('youtube', { upcoming: false })).toBe(true)
  expect(await live('youtube', { upcoming: true })).toBe(false)
})

test('the way back: kept when another channel opens from a page, forgotten once closed', () => {
  uploads = many(3)
  showChannel(channel(), { list: 'watched', filter: 'all' })
  const other = channel()
  showChannel(other, null)
  expect(useShownChannel()).toMatchObject({ channel: other, back: { list: 'watched' } })
  hideChannel()
  expect(useShownChannel().back).toBeNull()
})

const listed = { id: 'x1', kind: 'video', title: 'One', url: 'https://example.com/x1', thumbnail: null, published: new Date(START).toISOString(), duration: 60, live: false }
const from = { platform: 'youtube' as const, id: 'UCx', name: 'Somebody', icon: null }

test('adding one saves it; undone, it no longer shows', async () => {
  const undo = await addLatest(from, listed, false)
  expect(await db.addedVideos.toArray()).toMatchObject([{ videoId: 'youtube-x1', channel: 'Somebody' }])
  await undo()
  expect(await db.videoMarks.toArray()).toMatchObject([{ cleared: true, watched: false }])
  // Wanted after all
  await addLatest(from, listed, false)
  expect(await db.videoMarks.toArray()).toMatchObject([{ cleared: false }])
})

test('a watched one goes back to To watch; undone, it is watched as before', async () => {
  await addLatest(from, listed, false)
  const [{ id }] = await db.addedVideos.toArray()
  await db.videoMarks.put({ id, opened: true, watched: true, watchedAt: 123, updatedAt: 123 })
  const undo = await addLatest(from, listed, true)
  expect(await db.videoMarks.get(id)).toMatchObject({ watched: false })
  await undo()
  expect(await db.videoMarks.get(id)).toMatchObject({ watched: true, watchedAt: 123, opened: true })
})
