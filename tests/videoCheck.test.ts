import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// The Video tab's check of a followed channel (video.ts checkVideos) with a fake Worker and a fake
// Twitch website: a Twitch follow with "only these games" and the bell must get a pop-up card for a
// new video of that game, and Twitch's website failing must not fail the follow.

vi.mock('../src/i18n', () => ({ t: (text: string, values?: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key) => values?.[key] ?? key) }))
// The page's hook (useChecking) read directly: what the last check shows
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false })) // the pop-up's cards also come in dev (import.meta.env.DEV)
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
const alerted: string[][] = []
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: (ids: string[]) => void alerted.push(ids), removeVideoAlerts: () => {} }))

// What the Worker lists for the channel now; how many times a playlist was read (it always fails)
let playlistReads = 0
let listed: { id: string; title: string; live?: boolean; upcoming?: boolean; duration?: number; published?: string }[] = []
// The answer about one added video: gone from its site, or a passing problem
let oneAnswer = { status: 404, error: 'video-not-found' }
// The list failing: the Worker's error status, or no answer at all (offline)
let listFails: { status: number; error: string } | 'offline' | null = null
// What happens on this PC while the Worker answers
let meanwhile = async () => {}
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
globalThis.fetch = (async () => new Response('', { status: 404 })) as typeof fetch // DeArrow: nothing better
vi.mock('../src/igdb', () => ({
  isComplete: () => true,
  useConnection: () => null,
  igdbProxyFetch: async (endpoint: string, body: string) => {
    if (listFails === 'offline') throw Object.assign(new Error('Offline'), { offline: true })
    if (endpoint === 'video/list' && listFails) return new Response(JSON.stringify({ error: listFails.error }), { status: listFails.status })
    if (endpoint === 'video/list') {
      await meanwhile()
      return json({ videos: listed.map((video) => ({ kind: 'archive', url: '', thumbnail: null, published: new Date().toISOString(), duration: 3600, live: false, ...video })) })
    }
    if (endpoint === 'video/exists') return json({ existing: JSON.parse(body).ids })
    if (endpoint === 'video/one') return new Response(JSON.stringify({ error: oneAnswer.error }), { status: oneAnswer.status })
    if (endpoint === 'video/playlist') playlistReads++ // and fails
    return new Response('{}', { status: 404 })
  },
}))

// Twitch's website: every video plays Elden Ring (or its game in playing), or it fails
let twitchFails = false
const playing = new Map<string, string>()
globalThis.fetch = (async () => {
  if (twitchFails) return new Response('', { status: 500 })
  const edges = listed.map((video) => {
    const name = playing.get(video.id) ?? 'Elden Ring'
    return { cursor: video.id, node: { id: video.id, game: { name, displayName: name }, moments: null } }
  })
  return json({ data: { user: { videos: { pageInfo: { hasNextPage: false }, edges } } } })
}) as typeof fetch

;(globalThis as { window?: EventTarget }).window ??= new EventTarget() // changed() sends an event

const { alertMarkId, db } = await import('../src/db')
const { checkVideos, removeFollow, setFollowNotify } = await import('../src/video')

const FOLLOW = 'follow-1'

beforeEach(async () => {
  await Promise.all([db.videoFollows.clear(), db.videos.clear()])
  store.clear()
  alerted.length = 0
  twitchFails = false
  listFails = null
  meanwhile = async () => {}
  playing.clear()
  listed = [{ id: '1', title: 'Old stream' }]
  await db.videoFollows.put({
    id: FOLLOW, platform: 'twitch', channelId: '42', name: 'Streamer', icon: null, startAt: 0, deleted: false, updatedAt: 1,
    onlyWords: [], exceptWords: [], onlyGames: ['elden ring'], minMinutes: 0, hideShorts: false, music: false, notify: true,
  })
  await checkVideos() // its first check: what was there already, no cards
})

test('a new video of a chosen game gets its pop-up card', async () => {
  listed = [{ id: '2', title: 'New stream' }, ...listed]
  await checkVideos()
  expect(alerted).toEqual([['twitch-2']])
})

test('a stream kept for its game, known only after it’s saved, is filed by its folder', async () => {
  await db.videoFolders.put({ id: 'souls', name: 'Souls', parentId: null, channel: null, words: ['boss'], files: true, deleted: false, updatedAt: 1 })
  playing.set('3', 'Chess')
  listed = [{ id: '2', title: 'First boss' }, { id: '3', title: 'Chess boss' }, ...listed]
  await checkVideos()
  expect((await db.videoPlaces.toArray()).map((place) => [place.id, place.folderId])).toEqual([[alertMarkId('twitch-2'), 'souls']])
  await Promise.all([db.videoFolders.clear(), db.videoPlaces.clear()])
})

test('a stream still live is listed with its live mark, which goes once it’s over', async () => {
  listed = [{ id: '2', title: 'Subathon', live: true }, ...listed]
  await checkVideos()
  expect((await db.videos.get('twitch-2'))?.live).toBe(true)
  listed = [{ id: '2', title: 'Subathon' }, ...listed.slice(1)]
  await checkVideos()
  expect((await db.videos.get('twitch-2'))?.live).toBeUndefined()
})

test('a live stream deleted from Twitch loses its live mark, the one on air keeps it', async () => {
  const old = listed
  listed = [{ id: '2', title: 'Subathon', live: true }, ...old]
  await checkVideos()
  listed = [{ id: '3', title: 'Subathon, next part', live: true }, ...old] // 2 was deleted there
  await checkVideos()
  expect((await db.videos.get('twitch-2'))?.live).toBeUndefined()
  expect((await db.videos.get('twitch-2'))?.title).toBe('Subathon') // still listed: only the mark goes
  expect((await db.videos.get('twitch-3'))?.live).toBe(true)
})

test('another channel’s live stream keeps its live mark', async () => {
  const row = { platform: 'twitch', kind: 'archive', title: 'Other', url: '', thumbnail: null, published: Date.now(), duration: 60, gone: false, fresh: false, live: true } as const
  await db.videos.put({ ...row, id: 'twitch-9', channelId: '99' })
  await db.videoFollows.put({ ...(await db.videoFollows.get(FOLLOW))!, id: 'follow-2', channelId: '99' })
  await checkVideos([FOLLOW])
  expect((await db.videos.get('twitch-9'))?.live).toBe(true)
})

test('YouTube: several lives at once stay, one older than what was read too, a deleted one ends', async () => {
  const at = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString()
  await db.videoFollows.update(FOLLOW, { platform: 'youtube', channelId: 'UC1', onlyGames: [] })
  const live = (id: string, hours: number) => ({ id, title: id, live: true, upcoming: false, published: at(hours) })
  listed = [live('a', 1), live('b', 2), live('deleted', 3), { id: 'video', title: 'video', published: at(50) }, live('long', 200)]
  await checkVideos()
  listed = listed.filter((video) => !['deleted', 'long'].includes(video.id))
  await checkVideos()
  const lives = (await db.videos.toArray()).filter((video) => video.platform === 'youtube' && video.live).map((video) => video.id)
  expect(lives.sort()).toEqual(['youtube-a', 'youtube-b', 'youtube-long'])
})

test('an added live video loses its live mark once deleted, not on a passing problem', async () => {
  await db.addedVideos.put({ id: 'added', videoId: 'twitch-5', platform: 'twitch', channelId: '42', channel: 'Streamer', kind: 'archive', title: 'Pasted', url: 'https://www.twitch.tv/videos/5', thumbnail: null, published: Date.now(), duration: 60, live: true, gone: false } as never)
  oneAnswer = { status: 502, error: 'Twitch: 500' }
  await checkVideos()
  expect((await db.addedVideos.get('added'))?.live).toBe(true)
  oneAnswer = { status: 404, error: 'video-not-found' }
  await checkVideos()
  expect((await db.addedVideos.get('added'))?.live).toBeUndefined()
  await db.addedVideos.clear()
})

test("Twitch's website failing leaves the games for later, not the follow failed", async () => {
  twitchFails = true
  listed = [{ id: '2', title: 'New stream' }, ...listed]
  const before = (store.get('syncr.videoChecked') as Record<string, number>)[FOLLOW]
  await new Promise((resolve) => setTimeout(resolve, 5))
  await checkVideos()
  expect((store.get('syncr.videoChecked') as Record<string, number>)[FOLLOW]).toBeGreaterThan(before)
  expect((await db.videos.get('twitch-2'))?.games).toBeUndefined() // asked again next check
})

test('a live stream’s games are read again while live and once after its end, then no more', async () => {
  const games = async () => (await db.videos.get('twitch-2'))?.games?.map((game) => game.name)
  playing.set('2', 'Just Chatting')
  listed = [{ id: '2', title: 'Subathon', live: true }, ...listed]
  await checkVideos()
  expect(await games()).toEqual(['Just Chatting'])
  playing.set('2', 'Elden Ring') // changed game while live
  await checkVideos()
  expect(await games()).toEqual(['Elden Ring'])
  playing.set('2', 'Hades') // changed in its last minutes: read right after the end
  listed = [{ id: '2', title: 'Subathon' }, ...listed.slice(1)]
  await checkVideos()
  expect(await games()).toEqual(['Hades'])
  playing.set('2', 'Celeste') // over: not read again
  await checkVideos()
  expect(await games()).toEqual(['Hades'])
})

test('games read again but unchanged are not saved again (every save redraws the list)', async () => {
  listed = [{ id: '2', title: 'Subathon', live: true }, ...listed]
  await checkVideos()
  let saves = 0
  const count = () => void saves++
  db.videos.hook('updating', count)
  await checkVideos()
  db.videos.hook('updating').unsubscribe(count)
  expect(saves).toBe(0)
})

test('a live stream that only later plays a chosen game gets its pop-up card then, once', async () => {
  playing.set('2', 'Just Chatting')
  listed = [{ id: '2', title: 'Subathon', live: true }, ...listed]
  await checkVideos()
  expect(alerted).toEqual([])
  playing.set('2', 'Elden Ring')
  await checkVideos()
  expect(alerted).toEqual([['twitch-2']])
  await checkVideos()
  expect(alerted).toEqual([['twitch-2']])
})

test('a live stream too short at first gets its pop-up card once long enough; an ended one never', async () => {
  await db.videoFollows.update(FOLLOW, { minMinutes: 60 })
  listed = [{ id: '2', title: 'Subathon', live: true, duration: 600 }, { id: '3', title: 'Short one', duration: 600 }, ...listed]
  await checkVideos()
  expect(alerted).toEqual([])
  listed = [{ id: '2', title: 'Subathon', live: true, duration: 5400 }, ...listed.slice(1)]
  await checkVideos()
  expect(alerted).toEqual([['twitch-2']])
})

test('a YouTube stream waits while announced, then shows with its live mark; an older Worker’s live ones wait', async () => {
  await db.videoFollows.update(FOLLOW, { platform: 'youtube', channelId: 'UC1', onlyGames: [] })
  listed = [{ id: 'y1', title: 'Old video' }]
  store.clear()
  await checkVideos() // the YouTube follow's first check
  listed = [{ id: 'y2', title: 'Soon', live: true, upcoming: true }, { id: 'y3', title: 'Older Worker', live: true }, ...listed]
  await checkVideos()
  expect(await db.videos.get('youtube-y2')).toBeUndefined()
  expect(await db.videos.get('youtube-y3')).toBeUndefined()
  listed = [{ id: 'y2', title: 'Live now', live: true, upcoming: false }, ...listed.slice(1)]
  await checkVideos()
  expect((await db.videos.get('youtube-y2'))?.live).toBe(true)
  expect(alerted).toEqual([['youtube-y2']])
  listed = [{ id: 'y2', title: 'Live now', upcoming: false }, ...listed.slice(1)]
  await checkVideos()
  expect((await db.videos.get('youtube-y2'))?.live).toBeUndefined()
})

test('a failing playlist waits longer before each new try, unless Check for new videos is clicked', async () => {
  const { checkVideosNow } = await import('../src/video')
  await db.videoPlaylists.put({ id: 'list-1', listId: 'PL1', name: 'Playlist', keepChecking: true, deleted: false, updatedAt: 1 })
  playlistReads = 0
  await checkVideos()
  expect(playlistReads).toBe(1)
  await checkVideos() // a check soon after: still waiting
  expect(playlistReads).toBe(1)
  await checkVideosNow()
  expect(playlistReads).toBe(2)
  await db.videoPlaylists.clear()
})

// A temporary error (YouTube's backendError, Google busy, offline) shows only when the retry fails
// too (user, 2026-12-15); one that won't fix itself shows at once
test('a temporary failure shows only from its second time in a row', async () => {
  const { useChecking } = await import('../src/video')
  listFails = { status: 502, error: 'YouTube: backendError' }
  await checkVideos()
  expect(useChecking().errors).toEqual([])
  await checkVideos()
  expect(useChecking().errors).toEqual([{ name: 'Streamer', reason: 'YouTube: backendError' }])
  listFails = null
  await checkVideos()
  expect(useChecking().errors).toEqual([])
  listFails = { status: 502, error: 'YouTube: backendError' } // a new hiccup after it worked: hidden again
  await checkVideos()
  expect(useChecking().errors).toEqual([])
})

test('a failure that won’t fix itself shows at once', async () => {
  const { useChecking } = await import('../src/video')
  listFails = { status: 400, error: 'Unknown channel' }
  await checkVideos()
  expect(useChecking().errors).toEqual([{ name: 'Streamer', reason: 'Unknown channel' }])
})

test('no connection shows only from the second check in a row', async () => {
  const { useChecking } = await import('../src/video')
  listFails = 'offline'
  await checkVideos()
  expect(useChecking().errors).toEqual([])
  await checkVideos()
  expect(useChecking().errors).toEqual([{ reason: 'Offline' }])
  listFails = null
  await checkVideos()
  expect(useChecking().errors).toEqual([])
})

test('a follow removed during its check: no videos left behind, no card', async () => {
  listed = [{ id: '2', title: 'New stream' }, ...listed]
  meanwhile = () => removeFollow(FOLLOW)
  await checkVideos()
  expect(await db.videos.count()).toBe(0)
  expect(alerted).toEqual([])
  expect((store.get('syncr.videoChecked') as Record<string, number>)[FOLLOW]).toBeUndefined()
})

test('a follow changed during its check: its new choices count', async () => {
  listed = [{ id: '2', title: 'New stream' }, ...listed]
  meanwhile = () => setFollowNotify(FOLLOW, false)
  await checkVideos()
  expect(await db.videos.get('twitch-2')).toBeTruthy()
  expect(alerted).toEqual([])
})

test('a check cut by a database problem doesn’t block the next ones', async () => {
  const { useChecking } = await import('../src/video')
  const broken = vi.spyOn(db.videoPlaylists, 'toArray').mockRejectedValueOnce(new Error('disk'))
  await checkVideos().catch(() => {})
  broken.mockRestore()
  expect(useChecking().checking).toBe(false)
  listed = [{ id: '2', title: 'New stream' }, ...listed]
  await checkVideos()
  expect(await db.videos.get('twitch-2')).toBeTruthy()
})

test('the Queue drops videos this PC no longer has, and keeps the others', async () => {
  const { addToQueue, inQueue } = await import('../src/videoQueue')
  addToQueue('youtube-opened-from-a-note')
  addToQueue('twitch-1')
  await checkVideos()
  await vi.waitFor(() => expect(inQueue('youtube-opened-from-a-note')).toBe(false))
  expect(inQueue('twitch-1')).toBe(true)
})
