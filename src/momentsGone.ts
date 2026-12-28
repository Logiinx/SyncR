import { igdbProxyFetch } from './igdb'
import { read, write } from './localState'

// Whether a moments card's video (momentsCard.ts) is gone from its site: Twitch deletes its streams
// after 7 to 60 days. Asked from the Worker when a card shows, once a day per video at most. Kept on
// this device, not in the note: every device finds it out by itself, and nothing has to sync.
// Without a clear answer (offline, no proxy, a Worker without video), the card stays as it was.

const KEY = 'syncr.momentsGone' // video id ("twitch-123") → the last answer
const DAY = 24 * 60 * 60 * 1000
const FORGET_AFTER = 60 * DAY // not shown for that long: its card was probably deleted
const RETRY_AFTER = 5 * 60 * 1000
const TOGETHER = 200 // ms: the cards of a note that opens are asked in one request
const MOST = 500 // the Worker's limit per request

interface Answer {
  gone: boolean
  at: number // ms, when it was given
}

const waiting = new Set<string>()
const asking = new Set<string>()
const triedAt = new Map<string, number>() // the last ask that failed
const listeners = new Map<string, Set<() => void>>()
let timer: ReturnType<typeof setTimeout> | undefined

const answers = () => read<Record<string, Answer>>(KEY, {})

export const isVideoGone = (video: string) => answers()[video]?.gone ?? false

// Calls back when the answer changes. Returns how to stop.
export function onVideoGone(video: string, listener: () => void) {
  const those = listeners.get(video) ?? new Set()
  listeners.set(video, those.add(listener))
  return () => {
    those.delete(listener)
    if (!those.size && listeners.get(video) === those) listeners.delete(video)
  }
}

export function askVideoGone(video: string) {
  const now = Date.now()
  if (!/^(twitch|youtube)-./.test(video) || waiting.has(video) || asking.has(video)) return
  if (now - (answers()[video]?.at ?? 0) < DAY || now - (triedAt.get(video) ?? 0) < RETRY_AFTER) return
  waiting.add(video)
  timer ??= setTimeout(() => {
    timer = undefined
    const videos = [...waiting]
    waiting.clear()
    for (const platform of ['twitch', 'youtube']) {
      const those = videos.filter((one) => one.startsWith(`${platform}-`))
      for (let start = 0; start < those.length; start += MOST) void ask(platform, those.slice(start, start + MOST))
    }
  }, TOGETHER)
}

async function ask(platform: string, videos: string[]) {
  const siteId = (video: string) => video.slice(platform.length + 1)
  videos.forEach((video) => asking.add(video))
  try {
    const response = await igdbProxyFetch('video/exists', JSON.stringify({ platform, ids: videos.map(siteId) }), 30_000)
    if (!response.ok) throw new Error(String(response.status))
    const { existing } = await response.json()
    if (!Array.isArray(existing)) throw new Error('No list') // i18n-ok: never shown
    const there = new Set<string>(existing)
    const now = Date.now()
    const before = answers()
    const after = Object.fromEntries(Object.entries(before).filter(([, answer]) => now - answer.at < FORGET_AFTER))
    for (const video of videos) after[video] = { gone: !there.has(siteId(video)), at: now }
    write(KEY, after)
    for (const video of videos) {
      if (after[video].gone !== (before[video]?.gone ?? false)) listeners.get(video)?.forEach((listener) => listener())
    }
  } catch (e) {
    console.warn('Videos of moments not checked', e)
    videos.forEach((video) => triedAt.set(video, Date.now()))
  } finally {
    videos.forEach((video) => asking.delete(video))
  }
}
