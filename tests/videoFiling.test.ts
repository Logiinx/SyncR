import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Folders that file by themselves (videoFiling.ts), through real checks of a followed channel (video.ts
// checkVideos) with a fake Worker: which new videos go in, and that a move by hand always wins.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/animations', () => ({ animationsOn: () => false }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: () => {}, removeVideoAlerts: () => {} }))
let listed: { id: string; title: string; duration?: number; live?: boolean; upcoming?: boolean }[] = []
// DeArrow: what it answers for any group, by the site's id
let clearer: Record<string, string> = {}
globalThis.fetch = (async () => json(Object.fromEntries(Object.entries(clearer).map(([id, title]) => [id, { titles: [{ title, original: false, votes: 1, locked: false }] }])))) as typeof fetch
const PUBLISHED = new Date(Date.now() - 3600_000).toISOString()
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
vi.mock('../src/igdb', () => ({
  isComplete: () => true,
  useConnection: () => null,
  igdbProxyFetch: async (endpoint: string, body: string) => {
    if (endpoint === 'video/list') return json({ videos: listed.map((video) => ({ kind: 'video', url: '', thumbnail: null, published: PUBLISHED, duration: 3600, live: false, ...video })) })
    if (endpoint === 'video/exists') return json({ existing: JSON.parse(body).ids })
    return new Response('{}', { status: 404 })
  },
}))
;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { db, alertMarkId } = await import('../src/db')
const { askTitles, checkVideos } = await import('../src/video')
const { inQueue, queueFirst, leaveQueue } = await import('../src/videoQueue')
const { moveToFolder, putPlacesBack } = await import('../src/videoFolders')
const { localWins } = await import('../src/sync')
const { fileWaiting, fittingIn } = await import('../src/videoFiling')
const { learn, putBackOf, teachersOf } = await import('../src/videoSuggest')
const { suggestionFolders } = await import('../src/videoFolders')

const CHANNEL = 'youtube UC1'
const folder = (id: string, set = {}) => ({ id, name: id, parentId: null, channel: null, deleted: false, updatedAt: 1, ...set })
const placeOf = (id: string) => db.videoPlaces.get(alertMarkId(`youtube-${id}`))
const shown = (id: string, title: string) => ({ id: `youtube-${id}`, platform: 'youtube', channelId: 'UC1', channel: 'Kraig', title })
// The channel's videos sorted into a folder by hand before
const sortBefore = (folderId: string | null, count: number, from = 0) =>
  db.videoPlaces.bulkPut(Array.from({ length: count }, (_, i) => ({ id: `before-${from + i}`, folderId, clue: { channel: CHANNEL, channelName: 'Kraig', title: `Clip ${from + i}` }, updatedAt: 1 })))
async function find(...videos: typeof listed) {
  listed = [...videos, ...listed]
  await checkVideos()
}

beforeEach(async () => {
  await Promise.all([db.videoFollows, db.videos, db.videoFolders, db.videoPlaces, db.videoMarks, db.addedVideos, db.videoPlaylists, db.playlistVideos, db.videoTitles].map((table) => table.clear()))
  store.clear()
  clearer = {}
  await db.videoFollows.put({ id: 'f', platform: 'youtube', channelId: 'UC1', name: 'Kraig', icon: null, startAt: 0, deleted: false, updatedAt: 1, onlyWords: [], exceptWords: [], minMinutes: 0, hideShorts: false } as never)
  await db.videoFolders.put(folder('hike', { files: true }))
  await sortBefore('hike', 3)
  listed = [{ id: 'first', title: 'There from the start' }]
  await checkVideos() // its first check: what was there already
})

test('a new video of a sure channel goes in, still new, and says why; those there before stay in To sort', async () => {
  await find({ id: 'a', title: 'Something else' })
  expect(await placeOf('a')).toEqual({ id: alertMarkId('youtube-a'), folderId: 'hike', clue: null, filed: { sameChannel: true, words: [] }, updatedAt: Date.parse(PUBLISHED) })
  expect((await db.videos.get('youtube-a'))?.fresh).toBe(true)
  expect(await placeOf('first')).toBeUndefined()
})

test('one of the folder’s own words is enough', async () => {
  await db.videoPlaces.clear()
  await db.videoFolders.put(folder('hike', { files: true, words: ['hiking'] }))
  await find({ id: 'a', title: 'We hiked for days' }, { id: 'b', title: 'Cooking pasta' })
  expect((await placeOf('a'))?.filed).toEqual({ sameChannel: false, words: ['hiking'] })
  expect(await placeOf('b')).toBeUndefined()
})

test('nothing is filed with the switch off, or in a folder that isn’t suggested', async () => {
  await db.videoFolders.put(folder('hike'))
  await find({ id: 'a', title: 'A' })
  await db.videoFolders.put(folder('hike', { files: true, suggests: false }))
  await find({ id: 'b', title: 'B' })
  await db.videoFolders.put(folder('hike', { files: true, deleted: true }))
  await find({ id: 'c', title: 'C' })
  await db.videoFolders.put(folder('hike', { files: true, parentId: 'rewatch' }))
  await find({ id: 'd', title: 'D' })
  expect(await db.videoPlaces.count()).toBe(3) // those sorted before
})

test('turned on later, it leaves what was already in To sort', async () => {
  await db.videoFolders.put(folder('hike'))
  await find({ id: 'a', title: 'A' })
  await db.videoFolders.put(folder('hike', { files: true }))
  await find({ id: 'b', title: 'B' })
  expect(await placeOf('a')).toBeUndefined()
  expect((await placeOf('b'))?.folderId).toBe('hike')
})

test('left alone: already placed, watched, removed, added by link, in a playlist, left out by the follow', async () => {
  const id = (video: string) => alertMarkId(`youtube-${video}`)
  await db.videoPlaces.put({ id: id('back'), folderId: null, clue: null, updatedAt: 5 })
  await db.videoMarks.bulkPut([{ id: id('watched'), opened: true, watched: true, updatedAt: 1 }, { id: id('cleared'), opened: false, watched: false, cleared: true, updatedAt: 1 }])
  await db.addedVideos.put({ id: id('added'), videoId: 'youtube-added', platform: 'youtube', channelId: 'UC1', url: '', updatedAt: 1 } as never)
  await db.videoPlaylists.put({ id: 'p', listId: 'PL', name: 'P', keepChecking: false, deleted: false, updatedAt: 1 })
  await db.playlistVideos.put({ id: 'p', videos: [{ id: 'youtube-episode' }] } as never)
  await db.videoFollows.update('f', { minMinutes: 10 })
  await find(...['back', 'watched', 'cleared', 'added', 'episode'].map((video) => ({ id: video, title: video })), { id: 'short', title: 'short', duration: 60 }, { id: 'ok', title: 'ok' })
  expect(await placeOf('back')).toEqual({ id: id('back'), folderId: null, clue: null, updatedAt: 5 })
  for (const video of ['watched', 'cleared', 'added', 'episode', 'short']) expect(await placeOf(video)).toBeUndefined()
  expect((await placeOf('ok'))?.folderId).toBe('hike')
})

test('its place is saved before the video: it never shows in To sort', async () => {
  let placedFirst: boolean | undefined
  const hook = function (id: string) {
    if (id === 'youtube-a') placedFirst = placed.has(alertMarkId(id))
  }
  const placed = new Set<string>()
  const placeHook = (id: string) => void placed.add(id)
  db.videos.hook('creating', hook)
  db.videoPlaces.hook('creating', placeHook)
  await find({ id: 'a', title: 'A' })
  db.videos.hook('creating').unsubscribe(hook)
  db.videoPlaces.hook('creating').unsubscribe(placeHook)
  expect(placedFirst).toBe(true)
})

test('filing that fails leaves the video in To sort, and the check goes on', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const read = vi.spyOn(db.videoPlaces, 'toArray').mockRejectedValue(new Error('broken'))
  await find({ id: 'a', title: 'A' })
  read.mockRestore()
  warn.mockRestore()
  expect(await db.videos.get('youtube-a')).toBeDefined()
  expect(await placeOf('a')).toBeUndefined()
})

test('a song is never filed', async () => {
  await db.videoFollows.update('f', { music: true })
  await find({ id: 'a', title: 'A' })
  expect(await placeOf('a')).toBeUndefined()
})

test('filed videos teach nothing; one put back in To sort makes the channel unsure', async () => {
  await find({ id: 'a', title: 'A' }, { id: 'b', title: 'B' })
  await moveToFolder(shown('a', 'A'), null)
  expect(await placeOf('a')).toMatchObject({ folderId: null, clue: { channel: CHANNEL } })
  expect((await placeOf('a'))?.filed).toBeUndefined()
  await find({ id: 'c', title: 'C' }) // 3 here, 1 elsewhere: b doesn't count
  expect(await placeOf('c')).toBeUndefined()
})

test('moved by hand it counts as yours; Undo makes it filed by itself again', async () => {
  await db.videoFolders.put(folder('other'))
  await find({ id: 'a', title: 'A' })
  const before = await moveToFolder(shown('a', 'A'), 'other')
  expect((await placeOf('a'))?.filed).toBeUndefined()
  await putPlacesBack([{ videoId: 'youtube-a', place: before }])
  expect(await placeOf('a')).toMatchObject({ folderId: 'hike', clue: null, filed: { sameChannel: true } })
})

test('a move by hand on another device wins, even one made before this check', async () => {
  await find({ id: 'a', title: 'A' })
  const here = (await placeOf('a'))!
  expect(localWins(here, { ...here, folderId: 'other', filed: undefined, updatedAt: Date.now() - 60_000 })).toBe(false)
})

// ---------- A title that changes, a live ----------

const change = async (id: string, set: Partial<(typeof listed)[number]>) => {
  listed = listed.map((video) => (video.id === id ? { ...video, ...set } : video))
  await checkVideos()
}
const words = (...list: string[]) => folder('hike', { files: true, words: list })

test('renamed on the site (a live, or later), it goes in if the new title fits; only from To sort, never one you moved or queued', async () => {
  await db.videoPlaces.clear()
  await db.videoFolders.put(words('hotline'))
  await find({ id: 'live', title: 'Starting soon', live: true, upcoming: false }, { id: 'back', title: 'B' }, { id: 'queued', title: 'Q' }, { id: 'other', title: 'O' })
  await moveToFolder(shown('back', 'B'), null)
  queueFirst('youtube-queued')
  expect(inQueue('youtube-queued')).toBe(true)
  for (const id of ['live', 'back', 'queued']) await change(id, { title: 'HOTLINE: call in!' })
  await change('other', { title: 'Something else' })
  expect(await placeOf('live')).toMatchObject({ folderId: 'hike', filed: { words: ['hotline'] } })
  expect((await placeOf('back'))?.folderId).toBeNull()
  expect(await placeOf('queued')).toBeUndefined()
  expect(await placeOf('other')).toBeUndefined()
  leaveQueue(['youtube-queued'])
})

test('a word or channel added later still leaves what was there, also once renamed', async () => {
  await db.videoPlaces.clear()
  await find({ id: 'a', title: 'Hotline one' })
  await db.videoFolders.put(folder('hike', { files: true, words: ['hotline'], channelRules: [{ key: CHANNEL, name: 'Kraig', does: 'files' }] }))
  await change('a', { title: 'Hotline two' })
  await change('first', { title: 'Renamed' })
  expect(await placeOf('a')).toBeUndefined()
  expect(await placeOf('first')).toBeUndefined()
})

test('a live too short for its channel goes in once long enough, also after a restart', async () => {
  await db.videoFollows.update('f', { minMinutes: 10 })
  // Saved by a run before this one: nothing in memory waits for it
  await db.videos.put({ ...(await db.videos.get('youtube-first'))!, id: 'youtube-live', title: 'L', duration: 60, live: true })
  listed = [{ id: 'live', title: 'L', duration: 60, live: true, upcoming: false }, ...listed]
  await checkVideos()
  expect(await placeOf('live')).toBeUndefined()
  await change('live', { duration: 3600 })
  expect((await placeOf('live'))?.folderId).toBe('hike')
})

test('a word only in DeArrow’s title counts: known already, found right after the check, or days later', async () => {
  await db.videoPlaces.clear()
  await db.videoFolders.put(words('hotline'))
  await db.videoTitles.put({ id: 'youtube-known', title: 'Hotline, explained', checkedAt: Date.now() })
  clearer = { soon: 'The hotline story' }
  await find({ id: 'known', title: 'WOW' }, { id: 'soon', title: 'OMG' }, { id: 'late', title: 'NO WAY' })
  expect((await placeOf('known'))?.folderId).toBe('hike')
  await vi.waitFor(async () => expect((await placeOf('soon'))?.folderId).toBe('hike'))
  await vi.waitFor(async () => expect(await db.videoTitles.get('youtube-late')).toBeDefined())
  expect(await placeOf('late')).toBeUndefined()
  clearer = { late: 'Hotline again' }
  await db.videoTitles.update('youtube-late', { checkedAt: 0 })
  await askTitles([{ id: 'youtube-late', title: 'NO WAY', published: Date.now() }])
  expect((await placeOf('late'))?.folderId).toBe('hike')
})

// ---------- "3 videos in To sort fit here" ----------

// What the folder's window offers to move, for these videos of To sort
async function fitting(folderId: string, ...videos: ReturnType<typeof shown>[]) {
  const places = await db.videoPlaces.toArray()
  return fittingIn(learn(suggestionFolders(await db.videoFolders.toArray()), teachersOf(places), putBackOf(places)), folderId, videos)
}
const always = (key = CHANNEL) => ({ channelRules: [{ key, name: 'Kraig', does: 'files' as const }] })
const otherChannel = (id: string, title: string) => ({ ...shown(id, title), channelId: 'UC2', channel: 'Beau' })

test('a channel just set to always go here: its videos in To sort fit, not another channel’s', async () => {
  await db.videoPlaces.clear()
  await db.videoFolders.put(folder('hike', { files: true }))
  expect(await fitting('hike', shown('a', 'A'))).toEqual([])
  await db.videoFolders.put(folder('hike', { files: true, ...always() }))
  expect(await fitting('hike', shown('a', 'A'), otherChannel('b', 'B'))).toEqual([{ videoId: 'youtube-a', filed: { sameChannel: true, words: [] } }])
})

test('words and channels noticed for sure count too, a channel only suggested doesn’t', async () => {
  expect(await fitting('hike', shown('a', 'A'))).toHaveLength(1) // 3 sorted there by hand
  await db.videoPlaces.clear()
  await sortBefore('hike', 2)
  expect(await fitting('hike', shown('a', 'A'))).toEqual([])
  await db.videoFolders.put(folder('hike', { files: true, words: ['hiking'] }))
  expect(await fitting('hike', shown('a', 'We hiked'), shown('b', 'Pasta'))).toMatchObject([{ videoId: 'youtube-a', filed: { words: ['hiking'] } }])
})

test('nothing fits a folder that only suggests, or when two folders are both sure; an inner one goes first', async () => {
  await db.videoFolders.put(folder('hike', always()))
  expect(await fitting('hike', shown('a', 'A'))).toEqual([])
  await db.videoFolders.bulkPut([folder('hike', { files: true, words: ['trail'] }), folder('run', { files: true, words: ['race'] })])
  await db.videoPlaces.clear()
  expect(await fitting('hike', shown('a', 'Trail race'), shown('b', 'Trail'))).toMatchObject([{ videoId: 'youtube-b' }])
  await db.videoFolders.put(folder('run', { files: true, words: ['race'], parentId: 'hike' }))
  expect(await fitting('hike', shown('a', 'Trail race'))).toEqual([])
  expect(await fitting('run', shown('a', 'Trail race'))).toHaveLength(1)
})

test('moved, also those added by link or put back by hand; Undo gives each its old place', async () => {
  const id = (video: string) => alertMarkId(`youtube-${video}`)
  await db.videoFolders.put(folder('hike', { files: true, ...always() }))
  await moveToFolder(shown('back', 'Back'), null)
  await db.videoPlaces.update(id('back'), { syncedRev: 'r1' })
  await db.addedVideos.put({ id: id('added'), videoId: 'youtube-added', platform: 'youtube', channelId: 'UC1', url: '', updatedAt: 1 } as never)
  const old = (await placeOf('back'))!
  const fit = await fitting('hike', shown('new', 'New'), shown('back', 'Back'), shown('added', 'Added'))
  expect(fit.map((video) => video.videoId)).toEqual(['youtube-new', 'youtube-back', 'youtube-added'])

  const before = await fileWaiting('hike', fit)
  for (const video of ['new', 'back', 'added']) expect(await placeOf(video)).toMatchObject({ id: id(video), folderId: 'hike', clue: null, filed: { sameChannel: true, words: [] } })
  expect((await placeOf('back'))?.syncedRev).toBe('r1') // still the same file in Dropbox
  expect((await placeOf('back'))!.updatedAt).toBeGreaterThanOrEqual(old.updatedAt)
  expect(teachersOf(await db.videoPlaces.toArray())).toHaveLength(3) // those sorted before: these teach nothing

  await putPlacesBack(before)
  expect(await placeOf('new')).toMatchObject({ folderId: null, clue: undefined, filed: undefined })
  expect(await placeOf('back')).toMatchObject({ folderId: null, clue: old.clue })
  expect(await fitting('hike', shown('new', 'New'), shown('back', 'Back'))).toHaveLength(2) // offered again
})
