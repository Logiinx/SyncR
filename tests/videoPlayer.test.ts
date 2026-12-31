import { beforeEach, expect, test, vi } from 'vitest'

// The player window's side in the app (videoPlayer.ts), with fake window messages: opening a video
// another way goes on from where it is, and a watched video played again stays out of the Queue.

vi.mock('../src/i18n', () => ({ t: (text: string) => text, locale: () => 'en' }))
vi.mock('../src/animations', () => ({ animationsOn: () => true }))
vi.mock('../src/appearance', () => ({ currentZoom: () => 1, grayColors: (names: string[]) => Object.fromEntries(names.map((name) => [name, ''])), loadAppearance: () => ({ background: 'gray' }) }))
vi.mock('../src/links', () => ({ openLink: () => {} }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
}))
const watchedSet: string[] = []
let watchedChange = (_watched: boolean) => {} // the open video's Watched mark, ticked in the list
// A Twitch stream's next part (videoParts.ts): on this device, and Twitch's answer
const part = { id: 'twitch-456', platform: 'twitch' as const, title: 'Subathon, part 2 | !sub', channelId: 'c', url: 'https://www.twitch.tv/videos/456', thumbnail: null, watched: false, duration: 7200, live: true }
let knownPart: typeof part | null = null
let askedPart: { part: typeof part | null; end: number | null } = { part: null, end: 0 }
vi.mock('../src/videoParts', () => ({ PART_GAP: 30 * 60_000, knownNextPart: async () => knownPart, askNextPart: async () => askedPart, knownVideo: () => known() }))
let known: () => Promise<{ published: number } | undefined> = async () => undefined
vi.mock('../src/video', () => ({
  addOrFindVideo: async () => ({ video: { ...part, thumbnail: undefined } }),
  markOpened: async (id: string) => void opened.push(id),
  setWatched: async (id: string) => void watchedSet.push(id),
  watchWatched: (_id: string, onChange: (watched: boolean) => void) => {
    watchedChange = onChange
    return () => {}
  },
  watchRewatch: (_video: unknown, onChange: (inside: boolean | null) => void) => {
    rewatchChange = onChange
    return () => {}
  },
  intoRewatch: async (one: { id: string }) => {
    moves.push(`in ${one.id}`)
    if (rewatchFails) throw new Error('offline')
    rewatchChange(true)
    return async () => {
      moves.push(`back ${one.id}`)
      rewatchChange(false)
    }
  },
  leaveRewatch: async (one: { id: string }) => {
    moves.push(`out ${one.id}`)
    rewatchChange(false)
    return seenBefore
  },
  followOfChannel: () => undefined,
  channelKey: (of: { platform: string; channelId: string }) => `${of.platform} ${of.channelId}`,
  loadFollowsNow: async () => {},
  setFollowStartSkip: async () => {},
  watchAgain: async (one: { id: string; watched: boolean; again?: boolean }) => {
    if (!one.again || !one.watched) return one
    startedOver.push(one.id)
    return { ...one, watched: false }
  },
}))
const startedOver: string[] = [] // Rewatch's, played again
let rewatchChange = (_inside: boolean | null) => {} // the open video put in Rewatch or taken out
const moves: string[] = [] // in and out of Rewatch, from the player
let rewatchFails = false
let seenBefore = false
// Another streamer's POV: the answer to each name looked up, once the test gives it
const povAnswers = new Map<string, (answer: unknown) => void>()
vi.mock('../src/videoPov', () => ({ findPov: (typed: string) => new Promise((answer) => povAnswers.set(typed, answer)), povNames: () => [], startOf: async () => 0, sameMoment: () => 60 }))
vi.mock('../src/playerMoments', () => ({ watchMoments: (id: string) => void momentsOf.push(id) }))
const momentsOf: string[] = [] // whose saved moments the player's menu gets
vi.mock('../src/videoPlaylists', () => ({ nextInPlaylist: async () => null }))
const queued: string[] = [] // put first (opened by hand)
const joined: string[] = [] // joined at the top only when not in it (opened by ⏭ or one after another)
vi.mock('../src/videoQueue', () => ({ queueOpened: (id: string) => void queued.push(id), queueStarted: (id: string) => void joined.push(id) }))
const calls: { command: string; args: Record<string, unknown> }[] = []
let windowOpen = true
const opened: string[] = [] // taken off New
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args })
    return command === 'video_player_upcoming' || command === 'video_player_next' ? windowOpen : undefined
  },
}))
const handlers = new Map<string, (event: { payload: unknown }) => void>()
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => void handlers.set(name, handler),
}))
;(globalThis as Record<string, unknown>).document = { documentElement: {} }
;(globalThis as Record<string, unknown>).getComputedStyle = () => ({ getPropertyValue: () => '' })

const { momentLink, playVideo, trailerAddress } = await import('../src/videoPlayer')
const { resumePosition } = await import('../src/videoPositions')

const video = (watched = false) => ({ id: 'youtube-abcdefghijk', platform: 'youtube' as const, title: 'A video', channelId: 'c', url: 'https://youtu.be/abcdefghijk', watched, duration: 3600 })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const send = (name: string, payload: unknown) => handlers.get(name)!({ payload })

beforeEach(() => {
  store.clear()
  calls.length = 0
  queued.length = 0
  joined.length = 0
  watchedSet.length = 0
  opened.length = 0
  startedOver.length = 0
  moves.length = 0
  rewatchFails = seenBefore = false
  povAnswers.clear()
  knownPart = null
  askedPart = { part: null, end: 0 }
  windowOpen = true
  vi.useRealTimers()
})

// Opens it, then 4 s later (past the first reports of a page being replaced) it reports a place
async function openAndPlayTo(seconds: number, watched = false, start?: number) {
  playVideo(video(watched), undefined, start)
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  send('video-position', { t: seconds, length: 3600 })
}

test('another way goes on from where the video is, not from the link’s time', async () => {
  await openAndPlayTo(900, false, 600)
  send('video-bar', { action: 'another-way' })
  await settle()
  const way = calls.find((call) => call.command === 'video_player_way')!
  expect(way.args.address).toMatch(/[?&]t=900/) // the next way is yout-ube.com
  expect(way.args.address).not.toMatch(/[?&]t=600/)
})

test('a watched video played again: another way goes on from where it is, not from 0', async () => {
  await openAndPlayTo(900, true)
  send('video-bar', { action: 'another-way' })
  await settle()
  expect(calls.find((call) => call.command === 'video_player_way')!.args.address).toMatch(/[?&]t=900/)
})

test('a watched video played again stays out of the Queue', async () => {
  await openAndPlayTo(900, true)
  expect(queued).toEqual([])
})

test('one of Rewatch’s played again is a new viewing: from its start, in the Queue, then watched again', async () => {
  playVideo({ ...video(true), again: true })
  await settle()
  expect(startedOver).toEqual(['youtube-abcdefghijk'])
  const bar = JSON.parse(decodeURIComponent(calls.find((call) => call.command === 'open_video_player')!.args.bar as string))
  expect(bar.watched).toBe(false)
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  send('video-position', { t: 900, length: 3600 })
  expect(queued).toEqual(['youtube-abcdefghijk'])
  send('video-position', { t: 3590, length: 3600 })
  expect(watchedSet).toEqual(['youtube-abcdefghijk'])
})

test('one of Rewatch’s that comes next by ⏭ too', async () => {
  const next = { ...video(true), id: 'youtube-zzzzzzzzzzz', url: 'https://youtu.be/zzzzzzzzzzz', again: true }
  playVideo(video(), undefined, undefined, [{ video: next }])
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  send('video-next', undefined)
  await settle()
  expect(startedOver).toEqual(['youtube-zzzzzzzzzzz'])
  expect(calls.some((call) => call.command === 'video_player_next')).toBe(true)
})

test('a video stopped partway joins the Queue', async () => {
  await openAndPlayTo(900)
  expect(queued).toEqual(['youtube-abcdefghijk'])
})

test('it goes first in the Queue once per opening, again when opened again', async () => {
  await openAndPlayTo(900)
  send('video-position', { t: 905, length: 3600 }) // a later report: not again (dragged meanwhile, it stays there)
  expect(queued).toEqual(['youtube-abcdefghijk'])
  vi.useRealTimers()
  await openAndPlayTo(910)
  expect(queued).toEqual(['youtube-abcdefghijk', 'youtube-abcdefghijk'])
})

test('taken out of Watched while it plays, it joins the Queue again', async () => {
  await openAndPlayTo(900)
  watchedChange(true) // it left the Queue (video.ts)
  watchedChange(false)
  send('video-position', { t: 905, length: 3600 })
  expect(queued).toEqual(['youtube-abcdefghijk', 'youtube-abcdefghijk'])
})

test('the next one opened by ⏭ keeps its place in the Queue', async () => {
  const next = { ...video(), id: 'youtube-bbbbbbbbbbb', url: 'https://youtu.be/bbbbbbbbbbb' }
  playVideo(video(), undefined, undefined, [{ video: next }])
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  send('video-position', { t: 900, length: 3600 })
  send('video-next', {})
  await settle()
  vi.setSystemTime(Date.now() + 4000)
  send('video-position', { t: 300, length: 3600 })
  expect(queued).toEqual(['youtube-abcdefghijk'])
  expect(joined).toEqual(['youtube-bbbbbbbbbbb'])
})

// A Twitch stream still live, in our own player, played to the end of what's recorded so far
// waits: also a fake setTimeout, for the waits at its end (advanced by the test)
async function playLiveToItsEnd(finished: boolean, live = true, waits = false) {
  playVideo({ id: 'twitch-123', platform: 'twitch', title: 'Subathon', channelId: 'c', url: 'https://www.twitch.tv/videos/123', watched: false, duration: 3600, live })
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: waits ? ['Date', 'setTimeout'] : ['Date'] })
  if (finished) send('video-note', { code: 'finished', video: '123' })
  send('video-position', { t: 3600, length: 3600 })
}

test('a live stream’s end is no end: not Watched, the window stays, and it goes on from there', async () => {
  await playLiveToItsEnd(false)
  expect(watchedSet).toEqual([])
  expect(calls.some((call) => call.command === 'close_video_player')).toBe(false)
  expect(resumePosition('twitch-123')?.t).toBe(3600)
})

test('once our player says the stream is over, its end counts again', async () => {
  await playLiveToItsEnd(true)
  expect(watchedSet).toEqual(['twitch-123'])
  await vi.waitFor(() => expect(calls.some((call) => call.command === 'close_video_player')).toBe(true))
})

// A YouTube stream the list still says live, played by our own page, which says what it is
async function playYouTubeLive(says: ('live' | 'finished')[], seconds: number, live = true) {
  playVideo({ ...video(), live })
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  for (const code of says) send('video-note', { code, video: 'abcdefghijk' })
  send('video-position', { t: seconds, length: 3700, video: 'youtube-abcdefghijk' })
}

test('a YouTube stream already over when opened: its place is kept, and it goes on from there', async () => {
  await playYouTubeLive(['finished'], 900)
  expect(resumePosition('youtube-abcdefghijk')?.t).toBe(900)
  vi.useRealTimers()
  playVideo({ ...video(), live: true }) // the list hasn't been checked yet
  await settle()
  expect(calls.filter((call) => call.command === 'open_video_player').at(-1)!.args.address).toMatch(/[?&]start=900/)
})

test('a YouTube stream already over when opened: Watched near its end', async () => {
  await playYouTubeLive(['finished'], 3695)
  expect(watchedSet).toEqual(['youtube-abcdefghijk'])
})

test('a YouTube stream watched live, also past its end: no place kept, never Watched by itself', async () => {
  await playYouTubeLive(['live'], 900)
  expect(resumePosition('youtube-abcdefghijk')).toBeNull()
  send('video-note', { code: 'finished', video: 'abcdefghijk' })
  send('video-position', { t: 3695, length: 3700, video: 'youtube-abcdefghijk' })
  expect(resumePosition('youtube-abcdefghijk')).toBeNull()
  expect(watchedSet).toEqual([])
})

test('a stream the list didn’t know was live: the player’s word counts', async () => {
  await playYouTubeLive(['live'], 3695, false)
  expect(watchedSet).toEqual([])
})

const played = () => calls.find((call) => call.command === 'video_player_next')

// ---- Another streamer's POV ----
const vod = { id: 'twitch-1', platform: 'twitch' as const, title: 'First', channelId: 'c', url: 'https://www.twitch.tv/videos/1', watched: false, duration: 3600 }
const pov = (id: string) => ({ video: { ...vod, id: `twitch-${id}`, title: `POV ${id}`, channel: id }, at: 60, start: 0 })
const look = async (name: string) => {
  send('video-bar', { action: 'pov', name })
  await settle()
}
const answerPov = async (name: string, answer: unknown) => {
  povAnswers.get(name)!(answer)
  await settle()
}

test('two POV searches at once: only the last one asked for counts', async () => {
  playVideo(vod)
  await settle()
  await look('slow')
  await look('fast')
  const problems = () => calls.filter((call) => (call.args?.state as { problem?: string } | null)?.problem)
  await answerPov('slow', { problem: 'no-channel' })
  expect(problems()).toEqual([]) // it would show under the other name
  await answerPov('fast', pov('2'))
  expect(played()?.args.title).toBe('POV 2')
})

test('two POV searches at once: the first one’s video doesn’t play', async () => {
  playVideo(vod)
  await settle()
  await look('slow')
  await look('fast')
  await answerPov('slow', pov('3'))
  expect(played()).toBeUndefined()
  await answerPov('fast', pov('2'))
  expect(played()?.args.title).toBe('POV 2')
})

test('back from a POV: taken out of Watched before, it still stays out, and keeps its spot in the Queue', async () => {
  playVideo(vod)
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  send('video-position', { t: 900, length: 3600, video: vod.id })
  watchedChange(true)
  watchedChange(false)
  send('video-position', { t: 905, length: 3600, video: vod.id })
  const before = queued.length
  await look('other')
  await answerPov('other', pov('2'))
  send('video-bar', { action: 'back' })
  await settle()
  expect(calls.filter((call) => call.command === 'video_player_next').at(-1)!.args.title).toBe('First')
  vi.setSystemTime(Date.now() + 4000)
  send('video-position', { t: 3590, length: 3600, video: vod.id })
  expect(watchedSet).toEqual([])
  expect(queued.length).toBe(before)
})

test('⏭ just as the window closes: the next video wasn’t played, so it stays New', async () => {
  const next = { ...video(), id: 'youtube-bbbbbbbbbbb', url: 'https://youtu.be/bbbbbbbbbbb' }
  playVideo(video(), undefined, undefined, [{ video: next }])
  await settle()
  vi.useFakeTimers({ now: Date.now() + 4000, toFake: ['Date'] })
  windowOpen = false
  send('video-next', {})
  await settle()
  expect(played()).toBeDefined()
  expect(opened).toEqual([])
})

test('a double click on a video opens the window once', async () => {
  playVideo(video())
  playVideo(video())
  await settle()
  expect(calls.filter((call) => call.command === 'open_video_player').length).toBe(1)
  playVideo(video()) // clicked again later: opened again
  await settle()
  expect(calls.filter((call) => call.command === 'open_video_player').length).toBe(2)
})

test('a stream’s next part plays on at its end, whatever the setting', async () => {
  knownPart = part
  await playLiveToItsEnd(true, false)
  await vi.waitFor(() => expect(played()?.args.title).toBe('Subathon, part 2 | !sub'))
  expect(calls.some((call) => call.command === 'close_video_player')).toBe(false)
})

test('once found, the next part shows on ⏭ while the stream plays', async () => {
  askedPart = { part, end: Date.now() }
  await playLiveToItsEnd(false)
  send('video-note', { code: 'finished', video: '123' })
  await vi.waitFor(() => expect(calls.find((call) => call.command === 'video_player_upcoming')?.args.upcoming).toEqual({ title: 'Subathon, part 2', thumbnail: null }))
})

test('a part that can still come (a restart) is waited for at the end', async () => {
  askedPart = { part: null, end: Date.now() + 4000 } // just ended (the test's clock jumps 4 s)
  await playLiveToItsEnd(true, true, true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(played()).toBeUndefined()
  expect(calls.some((call) => call.command === 'close_video_player')).toBe(false)
  askedPart = { part, end: Date.now() } // the restart: Twitch has it a minute later
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(played()?.args.title).toBe('Subathon, part 2 | !sub'))
})

test('no next part comes within 10 min: the usual end', async () => {
  askedPart = { part: null, end: Date.now() + 4000 }
  await playLiveToItsEnd(true, true, true)
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(calls.some((call) => call.command === 'close_video_player')).toBe(true))
  expect(played()).toBeUndefined()
})

test('the window closed while waiting at the end: nothing plays', async () => {
  askedPart = { part: null, end: Date.now() + 4000 }
  await playLiveToItsEnd(true, true, true)
  windowOpen = false
  askedPart = { part, end: Date.now() }
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(calls.some((call) => call.command === 'video_player_upcoming')).toBe(true))
  await settle()
  expect(played()).toBeUndefined()
})

test('gone back while waiting at the end: it stays open, and its next end counts', async () => {
  askedPart = { part: null, end: Date.now() + 4000 }
  await playLiveToItsEnd(true, true, true)
  const end = calls.length
  send('video-position', { t: 100, length: 3600, video: 'twitch-123' }) // back to an earlier moment
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000)
  expect(calls.slice(end).some((call) => call.command === 'close_video_player')).toBe(false)
  askedPart = { part: null, end: null }
  send('video-position', { t: 3600, length: 3600, video: 'twitch-123' })
  await vi.advanceTimersByTimeAsync(10 * 60_000 + 1000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(calls.slice(end).some((call) => call.command === 'close_video_player')).toBe(true))
})

// The compressor's choice for the video's channel, given to the player (controls.js)
const compressorGiven = () => {
  const address = calls.filter((call) => call.command === 'open_video_player').at(-1)!.args.address as string
  return JSON.parse(new URLSearchParams(address.split('?')[1]).get('data')!).compressor
}

test('the compressor: Light for a new channel, then what was picked for that channel only', async () => {
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' })
  send('video-compressor', { on: false, strength: 'strong', video: 'youtube-abcdefghijk' })
  send('video-compressor', { on: true, strength: 'medium', video: 'youtube-another' }) // not the open video: ignored
  send('video-compressor', { on: true, strength: 'loud', video: 'youtube-abcdefghijk' }) // not a strength: ignored
  send('video-compressor', { on: true, strength: '6', video: 'youtube-abcdefghijk' }) // the old 1–7 steps aren't sent any more: ignored
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: false, strength: 'strong' })
  playVideo({ ...video(), id: 'youtube-otherchannel', channelId: 'd', url: 'https://youtu.be/otherchannel' })
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' })
})

// The volume given to the player (controls.js): the channel's own, else the normal one
const volumeGiven = () => {
  const address = calls.filter((call) => call.command === 'open_video_player').at(-1)!.args.address as string
  return JSON.parse(new URLSearchParams(address.split('?')[1]).get('data')!).volume
}
const other = { ...video(), id: 'youtube-otherchannel', channelId: 'd', url: 'https://youtu.be/otherchannel' }

test('the volume: kept for its channel only, the others start at the normal one', async () => {
  playVideo(video())
  await settle()
  expect(volumeGiven()).toEqual({ level: null, kept: true }) // no normal volume yet: the player tells its own
  send('video-volume', { level: 43, normal: true, video: 'youtube-abcdefghijk' })
  send('video-volume', { level: 90, normal: true, video: 'youtube-abcdefghijk' }) // already there: ignored
  send('video-volume', { level: 20, normal: false, video: 'youtube-abcdefghijk' })
  send('video-volume', { level: 70, normal: false, video: 'youtube-another' }) // not the open video: ignored
  send('video-volume', { level: 101, normal: false, video: 'youtube-abcdefghijk' }) // not a volume: ignored
  playVideo(other)
  await settle()
  expect(volumeGiven()).toEqual({ level: 45, kept: true })
  send('video-volume', { level: 0, normal: false, video: 'youtube-otherchannel' })
  playVideo(video())
  await settle()
  expect(volumeGiven()).toEqual({ level: 20, kept: true })
  playVideo(other)
  await settle()
  expect(volumeGiven()).toEqual({ level: 0, kept: true })
})

test('the volume: a video without a channel and a trailer start at the normal one, nothing is kept', async () => {
  store.set('syncr.videoPlayer', { normalVolume: 60 })
  playVideo({ ...video(), channelId: '' })
  await settle()
  expect(volumeGiven()).toEqual({ level: 60, kept: false })
  send('video-volume', { level: 10, normal: false, video: 'youtube-abcdefghijk' })
  expect(store.has('syncr.videoVolumes')).toBe(false)
  const data = new URLSearchParams(trailerAddress('abcdefghijk').split('?')[1]).get('data')!
  expect(JSON.parse(data).volume).toEqual({ level: 60, kept: false })
})

// The speed given to the player (controls.js): the channel's own, else Normal
const speedGiven = () => {
  const address = calls.filter((call) => call.command === 'open_video_player').at(-1)!.args.address as string
  return JSON.parse(new URLSearchParams(address.split('?')[1]).get('data')!).speed
}

test('the speed: kept for its channel only, Normal forgets it', async () => {
  playVideo(video())
  await settle()
  expect(speedGiven()).toEqual({ rate: 1, kept: true, live: false })
  send('video-speed', { rate: 150, video: 'youtube-abcdefghijk' })
  send('video-speed', { rate: 200, video: 'youtube-another' }) // not the open video: ignored
  send('video-speed', { rate: 160, video: 'youtube-abcdefghijk' }) // not one of the menu's: ignored
  playVideo(other)
  await settle()
  expect(speedGiven()).toEqual({ rate: 1, kept: true, live: false })
  playVideo({ ...video(), live: true })
  await settle()
  expect(speedGiven()).toEqual({ rate: 1.5, kept: true, live: true }) // the player starts it at Normal
  send('video-speed', { rate: 100, video: 'youtube-abcdefghijk' })
  expect(store.get('syncr.videoSpeeds')).toEqual({})
  playVideo(video())
  await settle()
  expect(speedGiven()).toEqual({ rate: 1, kept: true, live: false })
})

test('the speed: a video without a channel and a trailer start at Normal, nothing is kept', async () => {
  playVideo({ ...video(), channelId: '' })
  await settle()
  expect(speedGiven()).toEqual({ rate: 1, kept: false, live: false })
  send('video-speed', { rate: 200, video: 'youtube-abcdefghijk' })
  expect(store.has('syncr.videoSpeeds')).toBe(false)
  const data = new URLSearchParams(trailerAddress('abcdefghijk').split('?')[1]).get('data')!
  expect(JSON.parse(data).speed).toEqual({ rate: 1, kept: false, live: false })
})

test('the compressor: Clearer voices is kept with the strength', async () => {
  playVideo(video())
  await settle()
  send('video-compressor', { on: true, strength: 'none', voice: true, video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'none', voice: true })
  send('video-compressor', { on: false, strength: 'none', voice: false, video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: false, strength: 'none' })
})

test('the compressor: the noise level is kept with the strength, also for every channel', async () => {
  playVideo(video())
  await settle()
  send('video-compressor', { on: true, strength: 'none', voice: true, noise: 2, video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'none', voice: true, noise: 2 })
  send('video-compressor', { on: true, strength: 'medium', every: true, noise: 3, video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toMatchObject({ on: true, strength: 'medium', noise: 3, every: true })
  send('video-compressor', { on: true, strength: 'light', noise: 0, video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' })
  send('video-compressor', { on: true, strength: 'light', noise: 7, video: 'youtube-abcdefghijk' }) // not a level: none
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' })
})

test('the compressor: saved minus steps and a ticked noise row become noise levels, same sound', async () => {
  store.set('syncr.videoCompressor', {
    'youtube cbg1': { on: true, strength: 'bg1' },
    'youtube cbg2': { on: false, strength: 'bg2', voice: true },
    'youtube cbg3': { on: true, strength: 'bg3' },
    'youtube cticked': { on: true, strength: 'medium', noise: true },
    'youtube cboth': { on: true, strength: 'bg1', noise: true },
  })
  const now = {
    bg1: { on: true, strength: 'none', noise: 1 },
    bg2: { on: false, strength: 'none', voice: true, noise: 2 },
    bg3: { on: true, strength: 'none', noise: 3 },
    ticked: { on: true, strength: 'medium', noise: 3 },
    both: { on: true, strength: 'none', noise: 3 },
  }
  for (const [name, choice] of Object.entries(now)) {
    playVideo({ ...video(), channelId: `c${name}` })
    await settle()
    expect(compressorGiven()).toEqual(choice)
  }
})

test('the compressor: saved Peaks only, Voice and Custom with its box keep their sound', async () => {
  store.set('syncr.videoCompressor', {
    'youtube cpeaks': { on: true, strength: 'peaks', custom: { quiet: 5, loud: 5, voice: true } },
    'youtube cvoice': { on: false, strength: 'voice' },
    'youtube cbox': { on: true, strength: 'custom', custom: { quiet: 7, loud: 9, voice: true } },
    'youtube cboxunused': { on: true, strength: 'light', custom: { quiet: 7, loud: 9, voice: true } }, // its box only counted on Custom
  })
  const now = {
    peaks: { on: true, strength: 'custom', custom: { quiet: 0, loud: 10 } },
    voice: { on: false, strength: 'medium', voice: true },
    box: { on: true, strength: 'custom', custom: { quiet: 7, loud: 9 }, voice: true },
    boxunused: { on: true, strength: 'light', custom: { quiet: 7, loud: 9 } },
  }
  for (const [name, choice] of Object.entries(now)) {
    playVideo({ ...video(), channelId: `c${name}` })
    await settle()
    expect(compressorGiven()).toEqual(choice)
  }
})

test('the compressor: saved on the old 1–7 switch, each step becomes the nearest of Light, Medium, Strong', async () => {
  const old = { 1: 'light', 2: 'light', 3: 'medium', 4: 'medium', 5: 'medium', 6: 'strong', 7: 'strong', light: 'light', medium: 'medium', strong: 'strong', odd: 'light' }
  store.set('syncr.videoCompressor', Object.fromEntries(Object.keys(old).map((step) => [`youtube c${step}`, { on: step !== '4', strength: step }])))
  for (const [step, now] of Object.entries(old)) {
    playVideo({ ...video(), channelId: `c${step}` })
    await settle()
    expect(compressorGiven()).toEqual({ on: step !== '4', strength: now })
  }
})

test('the compressor: Custom keeps its numbers, also once another strength is picked', async () => {
  playVideo(video())
  await settle()
  send('video-compressor', { on: true, strength: 'custom-12-2', video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'custom', custom: { quiet: 12, loud: 2 } })
  send('video-compressor', { on: true, strength: 'strong', video: 'youtube-abcdefghijk' }) // its numbers stay for next time
  send('video-compressor', { on: true, strength: 'custom-16-2', video: 'youtube-abcdefghijk' }) // over 15: ignored
  send('video-compressor', { on: true, strength: 'custom', video: 'youtube-abcdefghijk' }) // no numbers: ignored
  send('video-compressor', { on: true, strength: 'custom-1-2-1', video: 'youtube-abcdefghijk' }) // the old form: ignored
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'strong', custom: { quiet: 12, loud: 2 } })
  send('video-compressor', { on: false, strength: 'custom-0-15', video: 'youtube-abcdefghijk' })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: false, strength: 'custom', custom: { quiet: 0, loud: 15 } })
})

test('the compressor: Custom saved without valid numbers falls back to Light', async () => {
  store.set('syncr.videoCompressor', { 'youtube c': { on: true, strength: 'custom', custom: { quiet: 3.5, loud: 2, voice: false } } })
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' })
})

test('the compressor: "Use on every channel" shares one choice, each channel keeps its own', async () => {
  const other = { ...video(), id: 'youtube-otherchannel', channelId: 'd', url: 'https://youtu.be/otherchannel' }
  playVideo(video())
  await settle()
  send('video-compressor', { on: true, strength: 'none', video: 'youtube-abcdefghijk' }) // this channel's own
  send('video-compressor', { on: true, strength: 'custom-9-3', every: true, voice: true, video: 'youtube-abcdefghijk' }) // ticked
  playVideo(other)
  await settle()
  const shared = { on: true, strength: 'custom', custom: { quiet: 9, loud: 3 }, voice: true, every: true }
  expect(compressorGiven()).toEqual({ ...shared, own: { on: true, strength: 'light' } })
  send('video-compressor', { on: false, strength: 'strong', every: true, video: 'youtube-otherchannel' }) // changed while ticked
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: false, strength: 'strong', custom: { quiet: 9, loud: 3 }, every: true, own: { on: true, strength: 'none' } })
  send('video-compressor', { on: true, strength: 'none', every: false, video: 'youtube-abcdefghijk' }) // unticked: its own again
  playVideo(other)
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'light' }) // never set: still Light
  playVideo(video())
  await settle()
  expect(compressorGiven()).toEqual({ on: true, strength: 'none' })
})

test('Note at a moment: the open video’s title, its link at that second, and all its card needs', async () => {
  await openAndPlayTo(900)
  const dates: [typeof known, number | null][] = [[async () => ({ published: 5 }), 5], [async () => undefined, null], [() => Promise.reject(new Error('closed')), null]]
  for (const [answer, published] of dates) {
    known = answer
    send('video-moment', { at: 754, video: 'youtube-abcdefghijk', shot: '/9j/' })
    await settle()
    const card = { video: 'youtube-abcdefghijk', title: 'A video', channel: null, published, at: 754, shot: '/9j/', picture: null }
    expect(calls.at(-1)).toEqual({ command: 'quick_card_moment', args: { moment: { title: 'A video', url: 'https://youtu.be/abcdefghijk?t=754', at: '12:34', card } } })
  }
})

test('Note at a moment of another video: no box, the player goes on', async () => {
  await openAndPlayTo(900)
  send('video-moment', { at: 754, video: 'youtube-zzzzzzzzzzz' })
  expect(calls.at(-1)).toEqual({ command: 'quick_card_moment', args: { moment: null } })
})

test('a moment’s link starts at that very second, on both sites', () => {
  const twitch = { ...video(), id: 'twitch-456', platform: 'twitch' as const }
  expect(momentLink(video(), 3754)).toBe('https://youtu.be/abcdefghijk?t=3754')
  expect(momentLink(twitch, 3754)).toBe('https://www.twitch.tv/videos/456?t=1h2m34s')
  expect(momentLink(twitch, 59)).toBe('https://www.twitch.tv/videos/456?t=0h0m59s')
})

test('a trailer has no Note at', () => {
  expect(decodeURIComponent(trailerAddress('abcdefghijk'))).toContain('"noteAt":""')
})

// ---- The ⋯ menu's Rewatch line ----
const lastNote = () => calls.filter((call) => call.command === 'video_player_note').at(-1)?.args.note
const menuTold = () => calls.filter((call) => call.command === 'video_menu_rewatch').map((call) => call.args.inside)
async function openWith(inside: boolean | null) {
  playVideo({ ...video(), id: 'youtube-fresh' }) // never played above: no "Resumed at" on the bar
  await settle()
  rewatchChange(inside)
}
const click = async (on: boolean) => {
  send('video-bar', { action: 'rewatch', on })
  await settle()
}

test('put in Rewatch from the player, then out again: undone, in the folder it was in', async () => {
  await openWith(false)
  await click(true)
  expect(lastNote()).toBe('Added to Rewatch')
  await click(false)
  expect(moves).toEqual(['in youtube-fresh', 'back youtube-fresh'])
  expect(lastNote()).toBe('Removed from Rewatch') // alone: not after "Added to Rewatch"
  expect(menuTold()).toEqual([false, true, false])
})

test('one already in Rewatch taken out: to Watched when seen before, else To sort', async () => {
  await openWith(true)
  await click(false)
  expect(moves).toEqual(['out youtube-fresh'])
  expect(lastNote()).toBe('Moved to {name}')
  // Taken out in the list meanwhile, then put back there: no longer the player's own to undo
  rewatchChange(false)
  await click(true)
  rewatchChange(false)
  rewatchChange(true)
  await click(false)
  expect(moves).toEqual(['out youtube-fresh', 'in youtube-fresh', 'out youtube-fresh'])
})

test('a click that no longer fits does nothing: already so, or it can’t go there', async () => {
  await openWith(true)
  await click(true)
  rewatchChange(null)
  await click(true)
  expect(moves).toEqual([])
})

test('Rewatch from the player failed: the bar says why, a new click tries again', async () => {
  await openWith(false)
  rewatchFails = true
  await click(true)
  expect(lastNote()).toBe('offline')
  rewatchFails = false
  await click(true)
  expect(lastNote()).toBe('Added to Rewatch')
})

test('another video: what was put in before it isn’t undone by its own line', async () => {
  await openWith(false)
  await click(true)
  playVideo({ ...video(), id: 'youtube-other' })
  await settle()
  rewatchChange(true)
  await click(false)
  expect(moves).toEqual(['in youtube-fresh', 'out youtube-other'])
})
