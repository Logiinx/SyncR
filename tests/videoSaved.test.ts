import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'

// What the Video tab keeps about videos (marks, Queue, removed ones, clearer titles) when a check runs
// or two changes happen at once: nothing comes back, gets lost or gets a card it shouldn't

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
const alerted: string[][] = []
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: (ids: string[]) => void alerted.push(ids), removeVideoAlerts: () => {} }))
let listed: { id: string; published: number }[] = []
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch // DeArrow: nothing better
vi.mock('../src/igdb', () => ({
  isComplete: () => true, useConnection: () => null,
  igdbProxyFetch: async (endpoint: string, body: string) => {
    const video = (one: { id: string; published: number }) => ({ kind: 'video', title: one.id, url: 'u', thumbnail: null, duration: 600, live: false, ...one, published: new Date(one.published).toISOString() })
    if (endpoint === 'video/list') return json({ videos: listed.map(video) })
    if (endpoint === 'video/exists') return json({ existing: JSON.parse(body).ids })
    if (endpoint === 'video/one') return json({ platform: 'youtube', channel: { id: 'UC1', name: 'Chan', icon: null }, video: video(listed[0]) })
    return new Response('{}', { status: 404 })
  },
}))
vi.stubGlobal('window', new EventTarget())
const { db } = await import('../src/db')
const V = await import('../src/video')
const { tidyTitles } = await import('../src/videoTitles')
const Q = await import('../src/videoQueue')
const DAY = 86_400_000
const now = Date.now()

beforeEach(async () => {
  await Promise.all([db.videoFollows.clear(), db.videos.clear(), db.videoMarks.clear(), db.addedVideos.clear(), db.videoTitles.clear(), db.playlistVideos.clear(), db.videoPlaylists.clear()])
  store.clear(); alerted.length = 0
  Q.leaveQueue(Q.queuedIds())
  await db.videoFollows.put({ id: 'f', platform: 'youtube', channelId: 'UC1', name: 'Chan', icon: null, startAt: 0, deleted: false, updatedAt: 1, onlyWords: [], exceptWords: [], onlyGames: [], minMinutes: 0, hideShorts: false, music: false, notify: true })
})

test('a removed old video listed again is not new', async () => {
  listed = [{ id: 'new', published: now - DAY }, { id: 'old', published: now - 60 * DAY }]
  await V.checkVideos()
  await V.setWatched('youtube-old', true)
  await db.videoMarks.update(V.videoMarkId('youtube-old'), { updatedAt: now - 40 * DAY })
  const page = listed
  listed = [page[0]]
  store.set('syncr.videoTidied', 0)
  await V.checkVideos()
  expect(await db.videos.get('youtube-old')).toBeUndefined() // removed
  listed = page // a newer one was deleted on YouTube: back on the first page
  await V.checkVideos()
  expect(await db.videos.get('youtube-old')).toBeUndefined()
  expect(alerted).toEqual([])
})

test('a video added by hand gets no pop-up card at the next check', async () => {
  listed = [{ id: 'a', published: now - DAY }]
  await V.checkVideos()
  listed = [{ id: 'b', published: now }, ...listed]
  await V.addOrFindVideo('x')
  await V.checkVideos()
  expect(alerted).toEqual([])
})

test('clearer titles asked for a channel’s latest videos stay after a check', async () => {
  await db.videoTitles.put({ id: 'youtube-x', title: 'Better', checkedAt: Date.now() })
  await tidyTitles()
  expect(await db.videoTitles.get('youtube-x')).toBeTruthy()
})

test('opened and marked watched at once: both are kept', async () => {
  await Promise.all([V.setWatched('youtube-a', true), V.markOpened('youtube-a')])
  expect(await db.videoMarks.get(V.videoMarkId('youtube-a'))).toMatchObject({ opened: true, watched: true })
})

test('a video added by hand to a full Queue stays in it', () => {
  for (let i = 0; i < 200; i++) Q.queueStarted(`s${i}`)
  Q.addToQueue('mine')
  expect(Q.inQueue('mine')).toBe(true)
})

test('the next episode joins the Queue when a removed playlist also has the video', async () => {
  const videos = ['e1', 'e2'].map((id, i) => ({ id, platform: 'youtube', channelId: 'c', kind: 'video', title: id, url: '', thumbnail: null, published: i, duration: 1 }))
  await db.playlistVideos.bulkPut([{ id: 'a', videos }, { id: 'b', videos }] as never)
  await db.videoPlaylists.bulkPut([{ id: 'a', deleted: true }, { id: 'b', deleted: false }].map((p) => ({ listId: p.id, name: '', keepChecking: false, updatedAt: 1, ...p })) as never)
  Q.queueStarted('e1')
  await V.setWatched('e1', true)
  expect(Q.queuedIds()).toEqual(['e2'])
})

test('the videos of a channel unfollowed on another device go at the next check', async () => {
  listed = [{ id: 'a', published: now - DAY }]
  await V.checkVideos()
  await db.videoFollows.update('f', { deleted: true })
  await V.checkVideos()
  expect(await db.videos.count()).toBe(0)
})

test('Video turned off during a check: no pop-up card', async () => {
  const { setModuleOn } = await import('../src/modules')
  listed = [{ id: 'a', published: now - DAY }]
  await V.checkVideos()
  listed = [{ id: 'b', published: now }, ...listed]
  const running = V.checkVideos()
  setModuleOn('video', false)
  await running
  setModuleOn('video', true)
  expect(alerted).toEqual([])
})
