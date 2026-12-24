import { igdbProxyFetch } from './igdb'
import { read, write } from './localState'
import { asPart, knownVideo, type Part } from './videoParts'

// Another streamer's point of view on the same moment of a Twitch past stream (user, 2026-12-05):
// their past stream that was running at that moment, and where in it that moment is. Found from
// the start times and lengths the Worker lists, as for a long stream's parts (videoParts.ts).

// A Twitch broadcast lasts 48 h at most: a past stream covering the moment started within this
const LONGEST = 49 * 3_600_000

interface Timed {
  id: string
  kind: string
  published: number
  duration: number
}

// The past stream running at that moment (ms), and how far in (seconds). Several (a restart): the
// one that started last before it. Highlights and uploads are cut from streams: not a POV.
export function pickPov<T extends Timed>(videos: T[], moment: number): { video: T; at: number } | null {
  let found: T | null = null
  for (const video of videos) {
    if (video.kind !== 'archive' || video.published > moment || video.published + video.duration * 1000 < moment) continue
    if (!found || video.published > found.published) found = video
  }
  return found && { video: found, at: Math.floor((moment - found.published) / 1000) }
}

// A Twitch name as typed or pasted: "name", "@name" or its channel's link. null: not one.
export function twitchLogin(typed: string): string | null {
  const match = typed.trim().match(/^(?:(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/)?@?([a-z0-9_]{1,25})\/?$/i)
  return match ? match[1].toLowerCase() : null
}

// start: when it started (ms), to find the same moment again from it (sameMoment)
export type PovFound = { video: Part & { channel: string; channelIcon: string | null }; at: number; start: number }
export type PovProblem = 'not-a-name' | 'no-channel' | 'not-found' | 'same'

// When the open video started (ms): from this device's lists, or else Twitch's (opened from a
// link). null: Twitch no longer has it. Other errors (offline, Twitch's hiccup) are thrown.
export async function startOf(video: { id: string; url: string }): Promise<number | null> {
  const known = await knownVideo(video.id)
  if (known) return known.published
  const response = await igdbProxyFetch('video/one', JSON.stringify({ link: video.url }), 15_000)
  const answer = await response.json().catch(() => null)
  if (answer?.error === 'video-not-found') return null
  if (!response.ok || !answer?.video) throw new Error(String(answer?.error ?? response.status))
  return Date.parse(answer.video.published)
}

// Their past stream at that moment (ms; the open video's start + how far it is, see startOf).
// openId: the open video, not "found" again. Errors other than these (offline, Twitch's hiccup)
// are thrown, with their message.
export async function findPov(typed: string, openId: string, moment: number): Promise<PovFound | { problem: PovProblem; name?: string }> {
  const login = twitchLogin(typed)
  if (!login) return { problem: 'not-a-name' }
  const channelResponse = await igdbProxyFetch('video/channel', JSON.stringify({ link: `twitch.tv/${login}` }), 15_000) // i18n-ok: an address
  const channel = await channelResponse.json().catch(() => null)
  if (channel?.error === 'channel-not-found' || (channelResponse.ok && channel?.platform !== 'twitch')) return { problem: 'no-channel' }
  if (!channelResponse.ok || !channel?.id) throw new Error(String(channel?.error ?? channelResponse.status))
  const since = new Date(moment - LONGEST).toISOString()
  const listResponse = await igdbProxyFetch('video/list', JSON.stringify({ platform: 'twitch', id: channel.id, since }), 30_000)
  const list = await listResponse.json().catch(() => null)
  if (!listResponse.ok || !Array.isArray(list?.videos)) throw new Error(String(list?.error ?? listResponse.status))
  const videos = (list.videos as { id: string; kind: string; title: string; url: string; thumbnail: string | null; published: string; duration: number; live?: boolean }[]).map((listed) => ({
    ...listed,
    id: `twitch-${listed.id}`, // i18n-ok
    published: Date.parse(listed.published),
  }))
  const found = pickPov(videos, moment)
  if (!found) return { problem: 'not-found', name: channel.name }
  if (found.video.id === openId) return { problem: 'same' }
  // The name shown can be in other letters (Korean, Japanese…), which can't be looked up
  rememberPovName(twitchLogin(channel.name) === login ? channel.name : login)
  return { video: { ...asPart(found.video, channel.id), channel: channel.name, channelIcon: channel.icon ?? null }, at: found.at, start: found.video.published }
}

// The same moment in another video (seconds in it): `seconds` into a video that started at `from`
// (ms), in one that started at `to`. Kept inside it (length in seconds; 0 or still live: no end).
export function sameMoment(from: number, seconds: number, to: number, length = 0): number {
  const at = Math.max(0, Math.floor((from + seconds * 1000 - to) / 1000))
  return length > 0 ? Math.min(at, length) : at
}

// The last 5 names used, newest first, to click instead of typing (this device only)
const NAMES_KEY = 'syncr.povNames'
const NAMES_KEPT = 5

export const povNames = () => read<string[]>(NAMES_KEY, []).filter(twitchLogin)

export function rememberPovName(name: string) {
  const others = povNames().filter((other) => other.toLowerCase() !== name.toLowerCase())
  write(NAMES_KEY, [name, ...others].slice(0, NAMES_KEPT))
}
