import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Old watched videos removed (videoTidy.ts): only watched or cleared ones past the limit, never one
// in a folder, a playlist or its channel's latest list; their Dropbox files remembered until gone.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
const stored = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (stored.has(key) ? stored.get(key) : fallback),
  write: (key: string, value: unknown) => stored.set(key, value),
}))
globalThis.window ??= new EventTarget() as never // changed() tells the page

const { db, alertMarkId } = await import('../src/db')
const { removeOldVideos, removedFiles, removeVideosOf } = await import('../src/videoTidy')

const DAY = 86_400_000
const now = Date.now()
const row = (id: string) => ({ id, platform: 'youtube' as const, channelId: 'c', kind: 'video', title: id, url: '', thumbnail: null, published: 0, duration: 60, gone: false })
const mark = (videoId: string, change: { watched?: boolean; cleared?: boolean; opened?: boolean }, daysAgo: number) => ({
  id: alertMarkId(videoId),
  opened: false,
  watched: false,
  ...change,
  updatedAt: now - daysAgo * DAY,
  syncedRev: 'rev',
})

beforeEach(async () => {
  stored.clear()
  await Promise.all([db.videos.clear(), db.videoMarks.clear(), db.addedVideos.clear(), db.videoPlaces.clear(), db.videoFolders.clear(), db.videoPlaylists.clear(), db.playlistVideos.clear(), db.settings.clear()])
})

test('only old watched or cleared videos go, with their rows and files', async () => {
  const ids = ['old-watched', 'old-cleared', 'new-watched', 'old-opened', 'old-listed', 'in-folder', 'in-rewatch', 'in-playlist', 'in-deleted-folder']
  await db.videos.bulkPut(ids.map((id) => row(`youtube-${id}`)))
  await db.videoMarks.bulkPut([
    mark('youtube-old-watched', { watched: true }, 40),
    mark('youtube-old-cleared', { cleared: true }, 40),
    mark('youtube-new-watched', { watched: true }, 10),
    mark('youtube-old-opened', { opened: true }, 400),
    mark('youtube-old-listed', { watched: true }, 40),
    mark('youtube-in-folder', { watched: true }, 40),
    mark('youtube-in-rewatch', { watched: true }, 40),
    mark('youtube-in-playlist', { watched: true }, 40),
    mark('youtube-in-deleted-folder', { watched: true }, 40),
  ])
  await db.videoFolders.bulkPut([
    { id: 'f1', name: 'Mine', parentId: null, channel: null, deleted: false, updatedAt: 0 },
    { id: 'f2', name: 'Gone', parentId: null, channel: null, deleted: true, updatedAt: 0 },
  ])
  await db.videoPlaces.bulkPut([
    { id: alertMarkId('youtube-in-folder'), folderId: 'f1', updatedAt: 0 },
    { id: alertMarkId('youtube-in-rewatch'), folderId: 'rewatch', updatedAt: 0 },
    { id: alertMarkId('youtube-in-deleted-folder'), folderId: 'f2', updatedAt: 0, syncedRev: 'rev' },
  ])
  await db.videoPlaylists.put({ id: 'p1', deleted: false } as never)
  await db.playlistVideos.put({ id: 'p1', videos: [row('youtube-in-playlist')] } as never)

  await removeOldVideos((video) => video.id === 'youtube-old-listed')

  const left = (await db.videos.toArray()).map((video) => video.id).sort()
  expect(left).toEqual(['youtube-in-folder', 'youtube-in-playlist', 'youtube-in-rewatch', 'youtube-new-watched', 'youtube-old-listed', 'youtube-old-opened'])
  expect(await db.videoMarks.count()).toBe(6)
  expect(await db.videoPlaces.get(alertMarkId('youtube-in-deleted-folder'))).toBeUndefined()
  const files = stored.get('syncr.videoRemovedFiles') as Record<string, string[]>
  expect(files.videomarks.sort()).toEqual(['youtube-old-watched', 'youtube-old-cleared', 'youtube-in-deleted-folder'].map(alertMarkId).sort())
  expect(files.videoplaces).toEqual([alertMarkId('youtube-in-deleted-folder')])
})

test('one a folder filed by itself goes like one in no folder, unless not watched yet or in Rewatch', async () => {
  const ids = ['filed', 'filed-waiting', 'filed-rewatch', 'by-hand']
  await db.videos.bulkPut(ids.map((id) => row(`youtube-${id}`)))
  await db.videoMarks.bulkPut(ids.map((id) => mark(`youtube-${id}`, id === 'filed-waiting' ? { opened: true } : { watched: true }, 40)))
  await db.videoFolders.bulkPut([
    { id: 'f1', name: 'Mine', parentId: null, channel: null, deleted: false, updatedAt: 0 },
    { id: 'f2', name: 'Again', parentId: 'rewatch', channel: null, deleted: false, updatedAt: 0 },
  ])
  const filed = { sameChannel: true, words: [] }
  await db.videoPlaces.bulkPut([
    { id: alertMarkId('youtube-filed'), folderId: 'f1', clue: null, filed, updatedAt: 0, syncedRev: 'rev' },
    { id: alertMarkId('youtube-filed-waiting'), folderId: 'f1', clue: null, filed, updatedAt: 0 },
    { id: alertMarkId('youtube-filed-rewatch'), folderId: 'f2', clue: null, filed, updatedAt: 0 },
    { id: alertMarkId('youtube-by-hand'), folderId: 'f1', clue: null, updatedAt: 0 },
  ])
  await removeOldVideos(() => false)
  expect((await db.videos.toArray()).map((video) => video.id).sort()).toEqual(['youtube-by-hand', 'youtube-filed-rewatch', 'youtube-filed-waiting'])
  expect((stored.get('syncr.videoRemovedFiles') as Record<string, string[]>).videoplaces).toEqual([alertMarkId('youtube-filed')])
})

test('an added video goes with its mark; Forever keeps all; once a day', async () => {
  const id = alertMarkId('youtube-added')
  await db.addedVideos.put({ ...row('youtube-added'), id, videoId: 'youtube-added', channel: 'C', channelIcon: null, updatedAt: 0, syncedRev: 'rev' })
  await db.videoMarks.put(mark('youtube-added', { watched: true }, 40))

  await db.settings.put({ name: 'video-keep-watched', value: null, updatedAt: 0 })
  await removeOldVideos(() => false)
  expect(await db.addedVideos.count()).toBe(1)

  // A week: still not run again the same day
  await db.settings.put({ name: 'video-keep-watched', value: 7, updatedAt: 0 })
  await removeOldVideos(() => false)
  expect(await db.addedVideos.count()).toBe(1)

  stored.delete('syncr.videoTidied')
  await removeOldVideos(() => false)
  expect(await db.addedVideos.count()).toBe(0)
  expect(await db.videoMarks.count()).toBe(0)
  expect((stored.get('syncr.videoRemovedFiles') as Record<string, string[]>).addedvideos).toEqual([id])
})

test('files stay listed until gone from Dropbox; one back here is left alone', async () => {
  stored.set('syncr.videoRemovedFiles', { videomarks: ['a', 'b', 'c'] })
  await db.videoMarks.put({ id: 'c', opened: true, watched: false, updatedAt: now })
  const take = removedFiles('videomarks', db.videoMarks)
  expect(await take(new Map([['a', 'r'], ['c', 'r']]))).toEqual(['a'])
  expect(await take(new Map())).toEqual([])
  expect(stored.get('syncr.videoRemovedFiles')).toEqual({})
})

test('a mark removed by another device takes its video along', async () => {
  await db.videos.bulkPut([row('youtube-x'), row('youtube-y')])
  await removeVideosOf([alertMarkId('youtube-x')])
  expect((await db.videos.toArray()).map((video) => video.id)).toEqual(['youtube-y'])
})
