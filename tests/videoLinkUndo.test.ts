import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'

// Undo on the pop-up's "Added to queue" card (videoPaste.ts): a link sent by mistake leaves nothing behind

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => {} }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {}, emit: async () => {} }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: () => {}, removeVideoAlerts: () => {} }))
vi.mock('../src/videoPlayer', () => ({ loadPlayerSettings: () => ({ copiedLink: 'queue' }), playVideo: () => {} }))
vi.mock('../src/videoPlaylists', () => ({ addPlaylist: async () => '', nextInPlaylist: async () => null }))
vi.mock('../src/igdb', () => ({
  isComplete: () => true, useConnection: () => null,
  igdbProxyFetch: async (_: string, body: string) => {
    const id = new URL(JSON.parse(body).link).searchParams.get('v')
    const video = { id, kind: 'video', title: id, url: 'u', thumbnail: null, duration: 600, live: false, published: new Date(1000).toISOString() }
    return new Response(JSON.stringify({ platform: 'youtube', channel: { id: 'UC1', name: 'Chan', icon: null }, video }), { status: 200 })
  },
}))
vi.stubGlobal('window', new EventTarget())
const { db } = await import('../src/db')
const { videoMarkId } = await import('../src/video')
const Q = await import('../src/videoQueue')
const { resumePosition, savePosition } = await import('../src/videoPositions')
const { loadQueuedNote } = await import('../src/queuedNote')
const { pasteLink, undoQueued } = await import('../src/videoPaste')

const send = async (id: string, time = '') => {
  await pasteLink(new URL(`https://www.youtube.com/watch?v=${id}${time}`), true)
  return loadQueuedNote()!
}
const markOf = (id: string) => db.videoMarks.get(videoMarkId(id))

beforeEach(async () => {
  await Promise.all([db.videoMarks.clear(), db.addedVideos.clear(), db.playlistVideos.clear(), db.videoPlaylists.clear()])
  Q.leaveQueue(Q.queuedIds())
  for (const id of ['youtube-one', 'youtube-two']) Q.addToQueue(id)
})

test('a new video: out of the Queue, out of To watch, its time forgotten', async () => {
  const note = await send('fresh', '&t=90')
  expect(Q.queuedIds()).toEqual(['youtube-fresh', 'youtube-one', 'youtube-two'])
  expect(resumePosition('youtube-fresh')).toMatchObject({ t: 90 })
  await undoQueued(note)
  expect(Q.queuedIds()).toEqual(['youtube-one', 'youtube-two'])
  expect(resumePosition('youtube-fresh')).toBeNull()
  expect(await markOf('youtube-fresh')).toMatchObject({ cleared: true })
  // Sent again after all: it shows
  await send('fresh')
  expect(await markOf('youtube-fresh')).toMatchObject({ cleared: false })
  expect(Q.queuedIds()[0]).toBe('youtube-fresh')
})

test('one already in To watch, not queued: stays in To watch, where it was before its time', async () => {
  await send('there')
  Q.leaveQueue(['youtube-there'])
  savePosition('youtube-there', { t: 30, length: 600 })
  const note = await send('there', '&t=200')
  expect(note.already).toBe(false)
  expect(resumePosition('youtube-there')).toMatchObject({ t: 200 })
  await undoQueued(note)
  expect(Q.queuedIds()).toEqual(['youtube-one', 'youtube-two'])
  expect(resumePosition('youtube-there')).toMatchObject({ t: 30 })
  expect((await markOf('youtube-there'))?.cleared).toBeFalsy()
})

test('a watched one: watched again, the same day', async () => {
  await send('seen')
  Q.leaveQueue(['youtube-seen'])
  await db.videoMarks.put({ id: videoMarkId('youtube-seen'), opened: true, watched: true, watchedAt: 123, updatedAt: 456 })
  const note = await send('seen')
  expect(await markOf('youtube-seen')).toMatchObject({ watched: false })
  await undoQueued(note)
  expect(await markOf('youtube-seen')).toMatchObject({ opened: true, watched: true, watchedAt: 123, changedAt: 456 })
  expect(Q.queuedIds()).toEqual(['youtube-one', 'youtube-two'])
})

test('one removed before: removed again', async () => {
  await send('gone')
  Q.leaveQueue(['youtube-gone'])
  await db.videoMarks.put({ id: videoMarkId('youtube-gone'), opened: true, watched: true, watchedAt: 123, cleared: true, updatedAt: 456 })
  await undoQueued(await send('gone'))
  expect(await markOf('youtube-gone')).toMatchObject({ watched: true, watchedAt: 123, cleared: true })
})

test('played since: its new spot stays', async () => {
  const note = await send('played', '&t=90')
  savePosition('youtube-played', { t: 120, length: 600 })
  await undoQueued(note)
  expect(resumePosition('youtube-played')).toMatchObject({ t: 120 })
})

test('an older card’s Undo only takes its own video out', async () => {
  const older = await send('first')
  await new Promise((done) => setTimeout(done, 5))
  await send('second')
  await undoQueued(older)
  expect(Q.queuedIds()).toEqual(['youtube-second', 'youtube-one', 'youtube-two'])
})
