import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// The player's ⋯ menu, "Add to Rewatch" and "Remove from Rewatch" (video.ts): where the video goes, and
// that taking it out again right after puts it back as it was.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: () => {}, removeVideoAlerts: () => {} }))
const asked: string[] = [] // looked up through the Worker
vi.mock('../src/igdb', () => ({
  isComplete: () => true,
  useConnection: () => undefined,
  igdbProxyFetch: async (path: string) => {
    asked.push(path)
    return new Response(JSON.stringify({ platform: 'youtube', channel: { id: 'c1', name: 'A channel', icon: null }, video: { id: 'v', kind: 'video', title: 'From a link', url: 'https://youtu.be/v', thumbnail: null, published: '2026-12-01T00:00:00Z', duration: 600 } }))
  },
}))
vi.stubGlobal('window', new EventTarget()) // a change saved tells the sync through it

const { intoRewatch, leaveRewatch, videoMarkId, watchRewatch } = await import('../src/video')
const { REWATCH } = await import('../src/videoFolders')
const { db } = await import('../src/db')

const open = { id: 'youtube-v', platform: 'youtube' as const, channelId: 'c1', url: 'https://youtu.be/v' }
const id = videoMarkId(open.id)
const place = async () => (await db.videoPlaces.get(id))?.folderId ?? null
const follow = (change: object = {}) => db.videoFollows.put({ id: 'f1', platform: 'youtube', channelId: 'c1', name: 'A channel', icon: null, onlyWords: [], exceptWords: [], hideShorts: false, minMinutes: 0, deleted: false, updatedAt: 1, ...change } as never)
const listed = () => db.videos.put({ ...open, kind: 'video', title: 'A video', thumbnail: null, published: 1, duration: 600, gone: false } as never)
const folder = (folderId: string, parentId: string | null) => db.videoFolders.put({ id: folderId, name: folderId, parentId, channel: null, deleted: false, updatedAt: 1 })
const put = (folderId: string | null) => db.videoPlaces.put({ id, folderId, clue: null, updatedAt: 1 } as never)
// What the menu's line would say now
const shows = () => new Promise<boolean | null>((resolve) => {
  const stop = watchRewatch(open, (inside) => {
    resolve(inside)
    setTimeout(() => stop())
  })
})

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
  asked.length = 0
})

test('from a folder of To watch into Rewatch, then undone: back in its folder', async () => {
  await follow()
  await listed()
  await folder('trips', null)
  await put('trips')
  expect(await shows()).toBe(false)
  const undo = await intoRewatch(open)
  expect(await place()).toBe(REWATCH)
  expect(await shows()).toBe(true)
  expect((await db.videoPlaces.get(id))!.clue).toMatchObject({ channelName: 'A channel', title: 'A video' })
  await undo()
  expect(await place()).toBe('trips')
  expect(asked).toEqual([]) // it was in the lists: nothing to look up
})

test('in one of Rewatch’s folders: it’s in Rewatch', async () => {
  await follow()
  await listed()
  await folder('space', REWATCH)
  await put('space')
  expect(await shows()).toBe(true)
  await folder('space', null) // the folder taken out
  expect(await shows()).toBe(false)
})

test('taken out: Watched when seen before (its ✓ and its day back), else To sort', async () => {
  await follow()
  await listed()
  await put(REWATCH)
  expect(await leaveRewatch(open)).toBe(false)
  expect(await place()).toBeNull()
  expect((await db.videoMarks.get(id))?.watched).toBeFalsy()
  await put(REWATCH)
  await db.videoMarks.put({ id, opened: true, watched: false, watchedAt: 50, updatedAt: 60 })
  expect(await leaveRewatch(open)).toBe(true)
  expect(await place()).toBeNull()
  expect(await db.videoMarks.get(id)).toMatchObject({ watched: true, watchedAt: 50 })
})

test('in no list (a note’s link): added, then in Rewatch; undone: in no list again', async () => {
  expect(await shows()).toBe(false)
  const undo = await intoRewatch(open)
  expect(asked).toEqual(['video/one'])
  expect(await place()).toBe(REWATCH)
  expect(await shows()).toBe(true)
  expect(await db.addedVideos.get(id)).toMatchObject({ title: 'From a link', channel: 'A channel' })
  await undo()
  expect(await shows()).toBe(false)
  expect((await db.videoMarks.get(id))!.cleared).toBe(true)
})

test('deleted from the lists while in Rewatch: no longer in it, and it can go back', async () => {
  await follow()
  await listed()
  await put(REWATCH)
  await db.videoMarks.put({ id, opened: true, watched: true, watchedAt: 50, cleared: true, updatedAt: 60 })
  expect(await shows()).toBe(false)
  await intoRewatch(open)
  expect(await shows()).toBe(true)
  expect((await db.videoMarks.get(id))!.watchedAt).toBe(50) // "Last watched" stays
})

test('a song or a playlist’s video can’t go there', async () => {
  await follow({ music: true })
  await listed()
  expect(await shows()).toBeNull()
  await follow()
  expect(await shows()).toBe(false)
  await db.videoPlaylists.put({ id: 'p', name: 'P', deleted: false, updatedAt: 1 } as never)
  await db.playlistVideos.put({ id: 'p', videos: [{ ...open }] } as never)
  expect(await shows()).toBeNull()
  await db.videoPlaylists.update('p', { deleted: true })
  expect(await shows()).toBe(false)
})
