import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { useLiveQuery } from 'dexie-react-hooks'
import { alertMarkId, changed, db, type AddedVideo, type PlaylistEpisode, type VideoFollow, type VideoMark, type VideoPlace, type VideoRow } from './db'
import { FieldProblem } from './fieldProblem'
import { t } from './i18n'
import { igdbProxyFetch, isComplete, useConnection } from './igdb'
import { read, useLocalState, write } from './localState'
import { moduleOn } from './modules'
import { inMusic, inRewatch, liveFolders, moveToFolder, putPlacesBack, REWATCH, type ShownVideo, suggestionFolders, withBuiltIn } from './videoFolders'
import { learn, putBackOf, teachersOf } from './videoSuggest'
import { fileNewVideos } from './videoFiling'
import { twitchPlaceholder } from './videoPicture'
import { checkPlaylists, nextInPlaylist, playlistFailures, playOrder } from './videoPlaylists'
import { forgetPositions } from './videoPositions'
import { passingStatus, showError } from './hiccups'
import { addVideoAlerts, removeVideoAlerts } from './videoAlerts'
import { backInQueue, inQueue, joinedAlone, leaveQueue, queuedIds, queueNow, replaceInQueue, useQueue } from './videoQueue'
import { addTwitchGames } from './videoTwitch'
import { saveMutedAhead } from './mutedSound'
import { betterTitles, checkTitles, tidyTitles, useDeArrow, videosHere, withBetterTitle } from './videoTitles'
import { hasVideo } from './platform'
import { removedBefore, removeOldVideos } from './videoTidy'

// The Video tab: a feed of new videos from followed YouTube and Twitch channels. For the owner's
// own use for now: it only exists when their Worker says so (their password + YOUTUBE_KEY, see
// proxy/igdb-worker.js). Everyone else sees nothing. PC only for now.

export const VIDEO_TAB = 'video' // its id among the open tabs (like GAMES_TAB)

const available = hasVideo()

// The Worker's answer, or null when it can't give one now (offline, Cloudflare trouble).
// Refused or unknown (a Worker without the video routes) = off.
async function askStatus() {
  try {
    const response = await igdbProxyFetch('video/status', '', 10_000)
    if (response.status >= 500) return null
    if (!response.ok) return false
    return (await response.json()).enabled === true
  } catch (e) {
    console.warn('Video: the proxy did not say whether it is on', e)
    return null
  }
}

// Whether to show the Video tab. Remembered, so it's there at once on start and when offline.
// Asked again at each start, and when the Worker's address or password changes (after a pause,
// as they're typed letter by letter in Settings).
export function useVideoEnabled() {
  const connection = useConnection()
  const [enabled, setEnabled] = useLocalState('syncr.videoFeed', false)
  const url = connection?.url
  const password = connection?.password
  useEffect(() => {
    if (!available || url === undefined) return // undefined: not loaded yet
    if (!isComplete({ url, password: password ?? '' })) {
      setEnabled(false)
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void askStatus().then((answer) => {
        if (!stale && answer !== null) setEnabled(answer)
      })
    }, 1000)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [url, password, setEnabled])
  return available && enabled
}

// ---------- Follows ----------

export interface VideoChannel {
  platform: VideoFollow['platform']
  id: string
  name: string
  icon: string | null
}

export type FollowSettings = Pick<VideoFollow, 'onlyWords' | 'exceptWords' | 'onlyGames' | 'minMinutes' | 'hideShorts' | 'music' | 'autoSkip' | 'saveMuted'>
export type PastChoice = 'today' | '30' | '60' | 'all'

const TWITCH_TABS = new Set(['about', 'clips', 'home', 'schedule', 'videos'])

// A pasted address in its shortest form: "name" for Twitch, "@name" for YouTube. What can't be
// shortened (youtube.com/channel/…, or another site) only loses what doesn't matter, or stays.
export function tidyChannelLink(text: string) {
  const typed = text.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    return typed
  }
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '')
  const parts = url.pathname.split('/').filter(Boolean)
  if (!parts.length || url.searchParams.has('v')) return typed // Just a name, or a video's link
  let path = parts.join('/')
  try {
    path = decodeURI(path)
  } catch {
    // Kept as it is
  }
  const [first, second] = path.split('/')
  if (host === 'twitch.tv') return parts.length === 1 || (parts.length === 2 && TWITCH_TABS.has(second)) ? first : `${host}/${path}`
  if (host === 'youtube.com') return first.startsWith('@') ? first : `${host}/${path}`
  return typed
}

// A bare name is a Twitch channel's: a YouTube handle starts with @ (the Worker knows how to
// read those and each site's links)
export async function findChannel(typed: string): Promise<VideoChannel> {
  const tidy = tidyChannelLink(typed)
  const link = /^[a-z0-9_]+$/i.test(tidy) ? `twitch.tv/${tidy}` : tidy // i18n-ok: an address
  const response = await igdbProxyFetch('video/channel', JSON.stringify({ link }), 15_000)
  const answer = await response.json().catch(() => null)
  if (response.ok && answer?.id) return answer
  // i18n-ok: the Worker's answer, not shown
  if (answer?.error === 'not-a-channel') throw new FieldProblem(t('This isn’t a channel. Write name for Twitch or @name for YouTube, or paste the channel’s link.'))
  // i18n-ok: the Worker's answer, not shown
  if (answer?.error === 'channel-not-found') throw new FieldProblem(t('No channel found at this link'))
  throw new Error(String(answer?.error ?? response.status))
}

export const looksLikeYouTube = (link: string) => /youtu|^\s*@/i.test(link)

// "hotline, Talk Show,, hotline" → hotline, Talk Show. Kept as typed; compared by titleKey.
export function wordList(text: string) {
  const words = new Map<string, string>()
  for (const word of text.split(',')) {
    const clean = word.trim()
    if (clean && !words.has(titleKey(clean))) words.set(titleKey(clean), clean)
  }
  return [...words.values()]
}

// Whole minutes; anything else (empty, negative, not a number) = off
export function minuteCount(text: string) {
  const minutes = Math.floor(Number(text))
  return Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 999) : 0
}

// Without capitals and accents: "Éte" is found by "ete"
function titleKey(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

// The Video tab's search: every word typed is in one of these texts (any order; capitals and
// accents ignored). Nothing typed: everything matches.
export function searchMatches(query: string, texts: (string | null | undefined)[]) {
  const words = titleKey(query).split(/\s+/).filter(Boolean)
  const keys = texts.flatMap((text) => (text ? [titleKey(text)] : []))
  return words.every((word) => keys.some((key) => key.includes(word)))
}

// Whether a follow's word lists keep this title
export function titleKept(follow: Pick<VideoFollow, 'onlyWords' | 'exceptWords'>, title: string) {
  const key = titleKey(title)
  const has = (word: string) => key.includes(titleKey(word))
  return (follow.onlyWords.length === 0 || follow.onlyWords.some(has)) && !follow.exceptWords.some(has)
}

// How far back a new follow starts. "Today" counts from this morning, so a video from earlier
// today still shows.
function startOf(past: PastChoice) {
  if (past === 'all') return 0
  const today = new Date().setHours(0, 0, 0, 0)
  if (past === 'today') return today
  return new Date(today).setDate(new Date(today).getDate() - Number(past))
}

export async function addFollow(channel: VideoChannel, settings: FollowSettings, past: PastChoice) {
  const same = await db.videoFollows.filter((follow) => !follow.deleted && follow.platform === channel.platform && follow.channelId === channel.id).first()
  if (same) throw new FieldProblem(t('You already follow {name}', { name: same.name }))
  await db.videoFollows.add({
    ...settings,
    id: crypto.randomUUID(),
    platform: channel.platform,
    channelId: channel.id,
    name: channel.name,
    icon: channel.icon,
    startAt: startOf(past),
    deleted: false,
    updatedAt: Date.now(),
  })
  changed()
  void checkVideos() // its videos, right away
}

export async function updateFollow(id: string, settings: FollowSettings) {
  await db.videoFollows.update(id, { ...settings, updatedAt: Date.now() })
  changed()
}

// The Follows window's bell
export async function setFollowNotify(id: string, notify: boolean) {
  await db.videoFollows.update(id, { notify, updatedAt: Date.now() })
  changed()
}

// The waiting screen at a video's start (src-tauri/player/startSkip.js): its switch, and its look
// (learned in the player, or forgotten from the channel's right-click menu)
export async function setFollowStartSkip(id: string, changes: Pick<VideoFollow, 'autoSkip'> | Pick<VideoFollow, 'startLooks'>) {
  await db.videoFollows.update(id, { ...changes, updatedAt: Date.now() })
  changed()
}

// A channel's page on its site. Twitch's is made of its login, which only its shown name tells (the
// same letters, except for names in Japanese, Korean…: null then).
export function channelAddress({ platform, channelId, name }: { platform: string; channelId: string; name: string }) {
  if (platform === 'youtube') return `https://www.youtube.com/channel/${channelId}`
  return /^\w{1,25}$/.test(name) ? `https://www.twitch.tv/${name.toLowerCase()}` : null
}

// The follow of a channel (channelKey), if it's followed
export const followOf = async (key: string) => db.videoFollows.filter((follow) => !follow.deleted && channelKey(follow) === key).first()

// The same at once, for the player's address (videoPlayer.ts): the follows kept as they change
// once loadFollowsNow was waited for (the player window's, on the PC)
let followsNow: VideoFollow[] = []
let followsLoaded: Promise<void> | null = null
export function loadFollowsNow() {
  followsLoaded ??= new Promise((done) => {
    liveQuery(() => db.videoFollows.filter((follow) => !follow.deleted).toArray()).subscribe((list) => {
      followsNow = list
      done()
    })
  })
  return followsLoaded
}
export const followOfChannel = (of: { platform: string; channelId: string }) => followsNow.find((follow) => channelKey(follow) === channelKey(of))

export async function removeFollow(id: string) {
  const follow = await db.videoFollows.get(id)
  await db.videoFollows.update(id, { deleted: true, updatedAt: Date.now() })
  if (follow) {
    const ids = (await db.videos.filter((video) => video.platform === follow.platform && video.channelId === follow.channelId).toArray()).map((video) => video.id)
    await db.videos.bulkDelete(ids)
    removeVideoAlerts(ids) // its pop-up cards
  }
  const checked = read<Record<string, number>>(CHECKED_KEY, {})
  delete checked[id]
  write(CHECKED_KEY, checked)
  const marks = read<ListMarks>(LIST_MARKS_KEY, {})
  delete marks[id]
  write(LIST_MARKS_KEY, marks)
  failures.delete(id)
  changed()
}

// The channels you follow, by name. undefined while loading.
export function useFollows() {
  return useLiveQuery(async () => {
    const follows = await db.videoFollows.filter((follow) => !follow.deleted).toArray()
    return follows.sort((a, b) => a.name.localeCompare(b.name))
  }, [])
}

// ---------- Videos ----------

const SOONEST_CHECK = 15 * 60 * 1000 // ms between checks, with few channels
const YOUTUBE_UNITS_A_DAY = 5000 // half of YouTube's daily 10,000: the test app and the pane use the same key
const DAY = 24 * 60 * 60 * 1000
const READ_BACK = 2 * DAY // a finished stream is dated from its start, so before the last check
const FIRST_RETRY = 5 * 60 * 1000 // a follow that failed; doubles each time, up to LAST_RETRY
const LAST_RETRY = 60 * 60 * 1000
const GONE_CHECK_EVERY = 24 * 60 * 60 * 1000
const CHECKED_KEY = 'syncr.videoChecked' // follow id → when its videos were last read
const GONE_KEY = 'syncr.videoGoneCheck'
// YouTube follow id → what its uploads list held when last read in full (Worker's "mark"), and when
const LIST_MARKS_KEY = 'syncr.videoListMarks'
// i18n-ok: "all that are still available" means from long before any video site
const LONG_AGO = '2000-01-01T00:00:00Z'

export interface ListedVideo {
  id: string
  kind: string
  title: string
  url: string
  thumbnail: string | null
  published: string
  duration: number
  live: boolean
  upcoming?: boolean // YouTube: announced, not started yet (missing from an older Worker: see hidden)
  keep?: number // Twitch past streams: the days Twitch keeps it (VideoRow)
}

let checking = false
let checkAgain = false
// What didn't work: a follow or playlist by its name, or (no name) the whole check
export type CheckError = { name?: string; reason: string }
let errors: CheckError[] = []
let checkState = { checking, errors }
let stoppedOffline = false // the last check couldn't reach the Worker: try again at the next tick
let offlineStreak = 0 // checks in a row that couldn't reach it: shown from the second (hiccups.ts)
export type CheckFailure = { count: number; retryAt: number; error: CheckError; passing: boolean }
const failures = new Map<string, CheckFailure>() // by follow id
// What to show of a failure, if it should show: a temporary one only from its second time in a row
export const failureShown = (failure: CheckFailure | undefined) =>
  failure && showError(failure.passing, failure.count > 1) ? failure.error : []
const listeners = new Set<() => void>()

function checkChanged() {
  checkState = { checking, errors }
  listeners.forEach((listener) => listener())
}

// For the page: a check is running, and what went wrong in the last one
export function useChecking() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => checkState,
  )
}

// An announced YouTube stream or premiere waits until it starts (user, 2026-11-30). An older Worker
// doesn't say "upcoming" and calls those live too: then every live one waits, as before.
export const notStarted = (video: Pick<ListedVideo, 'live' | 'upcoming'>) => video.upcoming ?? video.live

// A stream saved as live that the site doesn't list any more was deleted there: it's over (user: two
// Lives on one Twitch channel). Twitch always lists the one in progress. A YouTube live can be older
// than what was read, so there only when the list goes back past it.
async function endMissingLives(follow: VideoFollow, listed: ListedVideo[]) {
  const ids = new Set(listed.map((video) => `${follow.platform}-${video.id}`))
  const readTo = follow.platform === 'twitch' ? 0 : Math.min(...listed.map((video) => Date.parse(video.published)))
  const over = await db.videos.filter((row) => !!row.live && channelKey(row) === channelKey(follow) && !ids.has(row.id) && row.published > readTo).toArray()
  if (over.length) await db.videos.bulkUpdate(over.map((row) => ({ key: row.id, changes: { live: undefined } })))
}

// Saves what can be shown: no older than the follow's start; on YouTube no announced videos, on
// Twitch only streams (no highlights or clips). Also those still live (user: catch up on a
// weeks-long Twitch stream, join a YouTube one): each check gives its new length, the one after
// its end takes the live mark off. All of them, also those the word lists leave out: changing the lists then shows them at once, without
// asking the site again. Gives back the videos seen for the first time (none on its first check),
// those whose live just ended (their games are read one last time), and as they were those it knew.
// Each followed channel's latest list, as its last full answer this run gave it (an unchanged
// answer keeps it): a video in it is never removed as old (videoTidy.ts), the next check would
// bring it back as new. Not known yet: kept too.
const lastListed = new Map<string, Set<string>>() // channelKey → video ids

async function saveVideos(follow: VideoFollow, listed: ListedVideo[], firstCheck: boolean) {
  const all: VideoRow[] = listed
    // i18n-ok
    .filter((video) => (follow.platform === 'youtube' ? !notStarted(video) : video.kind === 'archive'))
    .filter((video) => Date.parse(video.published) >= follow.startAt)
    .map((video) => ({
      id: `${follow.platform}-${video.id}`,
      platform: follow.platform,
      channelId: follow.channelId,
      kind: video.kind,
      title: video.title,
      url: video.url,
      thumbnail: video.thumbnail,
      published: Date.parse(video.published),
      duration: video.duration,
      gone: false,
      ...(video.live && { live: true }),
      ...(video.keep && { keep: video.keep }),
    }))
  lastListed.set(channelKey(follow), new Set(all.map((row) => row.id)))
  const known = await db.videos.bulkGet(all.map((row) => row.id))
  // An old watched one removed here (videoTidy.ts) can be listed again: a newer video deleted on the
  // site moves it back onto the first page. It isn't news.
  const removed = firstCheck ? new Set<string>() : removedBefore()
  const rows = all.filter((row, i) => known[i] || !removed.has(row.id))
  // Filed before they're saved, or they'd blink in To sort (a Twitch one kept for its games: checkFollow)
  const knownIds = new Set(known.flatMap((row) => (row ? [row.id] : [])))
  if (!firstCheck) await fileNewVideos(follow, rows.filter((row) => !knownIds.has(row.id) && videoKept(follow, row)))
  // In one go, on top of what's saved now: a dot cleared meanwhile stays cleared, and nothing is
  // saved for a follow just removed
  const saved = await db.transaction('rw', db.videoFollows, db.videos, async () => {
    const still = await db.videoFollows.get(follow.id)
    if (!still || still.deleted) return null
    const olds = await db.videos.bulkGet(rows.map((row) => row.id))
    // Only what's new or different: every save redraws the list
    const changes = rows
      // A new follow's first videos are what you asked for, not news
      .map((row, i) => ({ ...row, games: olds[i]?.games, fresh: olds[i] ? olds[i].fresh : !firstCheck, foundAt: olds[i] ? olds[i].foundAt : firstCheck ? undefined : Date.now() }))
      .filter((row, i) => {
        const old = olds[i]
        return !old || old.gone || old.title !== row.title || old.thumbnail !== row.thumbnail || old.duration !== row.duration || !!old.live !== !!row.live || old.keep !== row.keep
      })
    if (changes.length) await db.videos.bulkPut(changes)
    return olds
  })
  if (!saved) return { fresh: [], ended: [], before: [] }
  await endMissingLives(follow, listed)
  return {
    fresh: firstCheck ? [] : rows.filter((_, i) => !saved[i]).map((row) => row.id),
    ended: rows.filter((row, i) => saved[i]?.live && !row.live).map((row) => row.id),
    before: firstCheck ? [] : saved.flatMap((row) => row ?? []),
  }
}

// New videos the rules don't keep yet, but may later (per follow, this run only): a stream still
// live (too short yet for "at least … minutes", or not on the chosen game yet), or whose games
// Twitch's website hasn't given yet. Asked again at each check, until kept (then a card) or over.
const keptLater = new Map<string, Set<string>>()

// The new videos the follow's rules keep, and those that just came to be kept. Read again from
// the database: a Twitch video's games come after it's saved (addTwitchGames), and "only these
// games" needs them.
async function keptNewVideos(follow: VideoFollow, ids: string[]) {
  const rows = await db.videos.bulkGet([...new Set([...ids, ...(keptLater.get(follow.id) ?? [])])])
  const waiting = new Set<string>()
  const kept = rows.flatMap((row) => {
    if (!row) return []
    if (videoKept(follow, row)) return [row.id]
    if (row.live || (row.platform === 'twitch' && !row.games)) waiting.add(row.id)
    return []
  })
  if (waiting.size) keptLater.set(follow.id, waiting)
  else keptLater.delete(follow.id)
  return kept
}

// These videos have been shown. One found before foundAt existed counts its week from now.
export async function clearFresh(videoIds: string[]) {
  const now = Date.now()
  const rows = (await db.videos.bulkGet(videoIds)).filter((row) => row?.fresh) as VideoRow[]
  // Only these: its games may be arriving at the same time (addTwitchGames)
  if (rows.length) await db.videos.bulkUpdate(rows.map((row) => ({ key: row.id, changes: { fresh: false, foundAt: row.foundAt ?? now } })))
  const shown = new Set(videoIds)
  await changeEpisodes((video) => (shown.has(video.id) && video.fresh ? { ...video, fresh: false, foundAt: video.foundAt ?? now } : video))
}

// The playlists' videos changed in one go, so a playlist read meanwhile isn't overwritten. The same
// video given back: not changed.
async function changeEpisodes(change: (video: PlaylistEpisode) => PlaylistEpisode) {
  await db.transaction('rw', db.playlistVideos, async () => {
    const lists = (await db.playlistVideos.toArray()).flatMap((list) => {
      const videos = list.videos.map(change)
      return videos.some((video, i) => video !== list.videos[i]) ? [{ ...list, videos }] : []
    })
    if (lists.length) await db.playlistVideos.bulkPut(lists)
  })
}

// The mouse rested on its row (VideoView.tsx): not "New" anymore (user, 2026-12-12). Its foundAt
// goes, like a follow's first videos, which never were; a later check keeps it gone.
export async function markSeen(videoId: string) {
  const row = await db.videos.get(videoId)
  if (row && (row.fresh || row.foundAt)) await db.videos.update(videoId, { fresh: false, foundAt: undefined })
  await changeEpisodes((video) => (video.id === videoId && (video.fresh || video.foundAt) ? { ...video, fresh: false, foundAt: undefined } : video))
}

const NEW_FOR = 7 * 24 * 60 * 60 * 1000
// The blue New dot (with not opened, gone or watched: tagNew in VideoView.tsx), also what the counts count
const hasDot = (video: { fresh?: boolean; foundAt?: number }) => !!video.fresh || isRecent(video)

// "New": found by a check less than a week ago, and not opened or rested on yet
export const isRecent = (video: { foundAt?: number }) => !!video.foundAt && Date.now() - video.foundAt < NEW_FOR

type ListMarks = Record<string, { mark: string; at: number }>

// One follow. The first time everything back to its start, then back to the last check, however
// long ago: nothing is skipped after a long time away. An unchanged YouTube list needs nothing
// more, but it's read in full once a day, as that also finds edited titles and pictures.
// Gives back the new videos its rules keep, and the follow as it is by then: it can be changed
// while the sites answer. null: it was removed meanwhile (its videos too), so nothing is saved.
async function checkFollow(asked: VideoFollow): Promise<{ follow: VideoFollow; found: string[] } | null> {
  let follow = asked
  let found: string[] = []
  const followNow = async () => {
    const now = await db.videoFollows.get(asked.id)
    return now && !now.deleted ? now : null
  }
  const lastChecked = read<Record<string, number>>(CHECKED_KEY, {})[follow.id]
  const listMark = read<ListMarks>(LIST_MARKS_KEY, {})[follow.id]
  const request = lastChecked
    ? {
        back: new Date(lastChecked - READ_BACK).toISOString(),
        known: listMark && Date.now() - listMark.at < DAY ? listMark.mark : undefined,
      }
    : { since: follow.startAt ? new Date(follow.startAt).toISOString() : LONG_AGO }
  const response = await igdbProxyFetch('video/list', JSON.stringify({ platform: follow.platform, id: follow.channelId, ...request }), 60_000)
  const answer = await response.json().catch(() => null)
  if (!response.ok || !(answer?.unchanged || Array.isArray(answer?.videos))) throw Object.assign(new Error(String(answer?.error ?? response.status)), { status: response.status })
  let now = await followNow()
  if (!now) return null
  follow = now
  if (!answer.unchanged) {
    const { fresh, ended, before } = await saveVideos(follow, answer.videos, !lastChecked)
    // Twitch's website failing only leaves the games for the next check: the list itself was read
    if (follow.platform === 'twitch') await addTwitchGames(follow, ended).catch((e) => console.warn('Twitch games failed', e))
    now = await followNow()
    if (!now) return null
    follow = now
    found = await keptNewVideos(follow, fresh)
    await fileNewVideos(follow, (await db.videos.bulkGet(found)).flatMap((row) => row ?? []))
    await fileChanged(follow, before)
    const marks = read<ListMarks>(LIST_MARKS_KEY, {})
    if (answer.mark) marks[follow.id] = { mark: answer.mark, at: Date.now() }
    else delete marks[follow.id]
    write(LIST_MARKS_KEY, marks)
  }
  write(CHECKED_KEY, { ...read<Record<string, number>>(CHECKED_KEY, {}), [follow.id]: Date.now() })
  return { follow, found }
}

// Videos this check already knew, filed if what changed makes them fit a folder (videoFiling.ts): a new
// title (a streamer renames a live; user, 2027-01-02), or the follow's rules keep it only now (a live long
// enough, its games read). before: as they were. keptNewVideos knows the second kind too, but only until
// SyncR restarts.
async function fileChanged(follow: VideoFollow, before: VideoRow[]) {
  const now = await db.videos.bulkGet(before.map((row) => row.id))
  const kept: VideoRow[] = []
  const retitled: VideoRow[] = []
  before.forEach((old, i) => {
    const row = now[i]
    if (!row || inQueue(row.id) || !videoKept(follow, row)) return
    if (!videoKept(follow, old)) kept.push(row)
    else if (row.title !== old.title) retitled.push(row)
  })
  await fileNewVideos(follow, kept)
  if (!retitled.length) return
  const better = await betterTitles(retitled.map((row) => row.id))
  await fileNewVideos(follow, retitled, new Map(before.map((old) => [old.id, { title: old.title, better: better.get(old.id) }])))
}

// Asks DeArrow for these videos' better titles (videoTitles.ts). One in To sort that fits a folder only
// with its new title goes in (user, 2027-01-02): a word you see in a title counts.
export async function askTitles(videos: Parameters<typeof checkTitles>[0]) {
  const retitled = await checkTitles(videos)
  if (!retitled.size) return
  const rows = (await db.videos.bulkGet([...retitled.keys()])).flatMap((row) => (row && !inQueue(row.id) ? [row] : []))
  for (const follow of rows.length ? await db.videoFollows.filter((one) => !one.deleted).toArray() : []) {
    const its = rows.filter((row) => channelKey(row) === channelKey(follow) && videoKept(follow, row))
    await fileNewVideos(follow, its, new Map(its.map((row) => [row.id, { title: row.title, better: retitled.get(row.id) }])))
  }
}

const askTitlesOf = async (ids: string[]) => askTitles((await db.videos.bulkGet(ids)).flatMap((row) => row ?? []))

// The pop-up's new videos (videoAlerts.ts, PC): a bell follow's new videos, unless this is its
// first check since SyncR started, or the first after a long gap (the PC slept). User: no cards
// then, "I'll see them in To watch anyway". Per follow: when it was last checked fine, this run.
const checkedThisRun = new Map<string, number>()
const AWAY = 60 * 60 * 1000 // at least; longer when checks are further apart (YouTube's quota)

async function alertNewVideos(follow: VideoFollow, found: string[], every: number) {
  const before = checkedThisRun.get(follow.id)
  const now = Date.now()
  checkedThisRun.set(follow.id, now)
  if (!follow.notify || !found.length || before === undefined || now - before > Math.max(AWAY, 2 * every)) return
  // Not one you already know: added by its link, queued, opened or watched before this check saw it
  const ids = found.map(videoMarkId)
  const [marks, added] = await Promise.all([db.videoMarks.bulkGet(ids), db.addedVideos.bulkGet(ids)])
  const news = found.filter((id, i) => !added[i] && !marks[i]?.opened && !marks[i]?.watched && !marks[i]?.cleared && !inQueue(id))
  // Video can be turned off while a check runs
  if (news.length && hasVideo() && moduleOn('video')) addVideoAlerts(news)
}

// Added videos still live: their new length, title and picture, and the end of the live.
// No follow's check sees them. updatedAt stays: every device finds this out by itself.
// After the end too, while the picture is still Twitch's "processing" one (it shows a "?" while
// live, and often still right after the end): until the real one comes, 3 days after the end at most.
const PICTURE_WAIT = 3 * 24 * 3600_000
async function refreshLiveAdded() {
  const waiting = (video: AddedVideo) =>
    twitchPlaceholder(video.thumbnail) && Date.now() < video.published + video.duration * 1000 + PICTURE_WAIT
  for (const row of await db.addedVideos.filter((video) => (!!video.live || waiting(video)) && !video.gone).toArray()) {
    const response = await igdbProxyFetch('video/one', JSON.stringify({ link: row.url }), 15_000)
    if (!response.ok) {
      // Deleted: no longer live. checkGone says it's gone
      const answer = await response.json().catch(() => null)
      if (row.live && answer?.error === 'video-not-found') await db.addedVideos.update(row.id, { live: undefined }) // i18n-ok
      continue
    }
    const { video } = await response.json()
    if (!video) continue
    await db.addedVideos.update(row.id, { title: video.title, thumbnail: video.thumbnail, duration: video.duration, live: video.live ? true : undefined, keep: video.keep })
  }
}

// Once a day: which videos waiting to be watched are gone from their site. Twitch deletes old
// streams. Only with a clear answer: a problem now changes nothing.
async function checkGone() {
  if (Date.now() - read<number>(GONE_KEY, 0) < GONE_CHECK_EVERY) return
  const marks = new Map((await db.videoMarks.toArray()).map((mark) => [mark.id, mark]))
  const waiting = (await db.videos.toArray()).filter((video) => !marks.get(videoMarkId(video.id))?.watched)
  const waitingAdded = (await db.addedVideos.toArray()).filter((video) => !marks.get(video.id)?.watched)
  for (const platform of ['twitch', 'youtube'] as const) {
    const siteId = (videoId: string) => videoId.slice(platform.length + 1)
    const rows = waiting.filter((video) => video.platform === platform)
    const added = waitingAdded.filter((video) => video.platform === platform)
    const ids = [...new Set([...rows.map((row) => siteId(row.id)), ...added.map((row) => siteId(row.videoId))])]
    const existing = new Set<string>()
    for (let start = 0; start < ids.length; start += 500) {
      const response = await igdbProxyFetch('video/exists', JSON.stringify({ platform, ids: ids.slice(start, start + 500) }), 30_000)
      if (!response.ok) return
      for (const id of (await response.json()).existing) existing.add(id)
    }
    const changes = rows.filter((row) => row.gone === existing.has(siteId(row.id)))
    // Only the mark: the rows were read before the wait
    if (changes.length) await db.videos.bulkUpdate(changes.map((row) => ({ key: row.id, changes: { gone: !row.gone } })))
    // updatedAt stays: every device finds this out by itself
    for (const row of added) {
      if (row.gone === existing.has(siteId(row.videoId))) await db.addedVideos.update(row.id, { gone: !row.gone })
    }
  }
  write(GONE_KEY, Date.now())
}

// Reads all followed channels, one after the other. Asked again while running (a new follow):
// one more round after this one.
// only: just these follows (those due for a retry).
export async function checkVideos(only?: string[]) {
  if (checking) {
    checkAgain = true
    return
  }
  checking = true
  checkChanged()
  try {
    await checkRounds(only)
  } finally {
    // Also after a problem (the database): or no check would run again until SyncR restarts
    checking = false
    checkChanged()
  }
}

async function checkRounds(only?: string[]) {
  do {
    checkAgain = false
    stoppedOffline = false
    let offlineMessage: string | null = null
    const follows = await db.videoFollows.filter((follow) => !follow.deleted).toArray()
    const every = checkEvery(follows, read<ListMarks>(LIST_MARKS_KEY, {}))
    for (const follow of follows.filter((follow) => !only || only.includes(follow.id))) {
      try {
        const checked = await checkFollow(follow)
        // Here, not only when the list shows: no list may be open, and the pop-up's cards show them too
        if (checked?.found.length) void askTitlesOf(checked.found).catch((e) => console.warn('Better video titles not read', e))
        if (checked) await alertNewVideos(checked.follow, checked.found, every)
        failures.delete(follow.id)
      } catch (e) {
        console.warn(`Video check failed (${follow.platform})`, e) // i18n-ok: never the channel's name
        // Offline: one message, no need to try the others
        if ((e as { offline?: boolean }).offline) {
          stoppedOffline = true
          offlineMessage = (e as Error).message
          break
        }
        const count = (failures.get(follow.id)?.count ?? 0) + 1
        failures.set(follow.id, {
          count,
          retryAt: Date.now() + Math.min(FIRST_RETRY * 2 ** (count - 1), LAST_RETRY),
          error: { name: follow.name, reason: e instanceof Error ? e.message : String(e) },
          passing: passingStatus(e),
        })
      }
    }
    if (!stoppedOffline && !only) {
      const force = forcePlaylists
      forcePlaylists = false
      offlineMessage = await checkPlaylists(force)
    }
    if (offlineMessage) stoppedOffline = true
    offlineStreak = stoppedOffline ? offlineStreak + 1 : 0
    if (!stoppedOffline && !only) await refreshLiveAdded().catch((e) => console.warn('Video check failed', e))
    // Even when a follow failed (a deleted channel fails every time): checkGone stops by itself
    // at the first unclear answer
    if (!stoppedOffline) await checkGone().catch((e) => console.warn('Video check failed', e))
    // In the background: downloads can take minutes, the list doesn't wait for them
    if (!stoppedOffline) void saveMutedAhead(videoKept)
    if (!stoppedOffline && !only) {
      await removeUnfollowed().catch((e) => console.warn('Removing old videos failed', e))
      const followed = new Set(follows.map(channelKey))
      // A channel no longer followed lists nothing any more
      const listed = (row: VideoRow) => followed.has(channelKey(row)) && (lastListed.get(channelKey(row))?.has(row.id) ?? true)
      await removeOldVideos(listed).catch((e) => console.warn('Removing old videos failed', e))
    }
    if (!stoppedOffline) void tidyTitles().catch((e) => console.warn('Tidying video titles failed', e))
    if (!stoppedOffline) void tidyQueue().catch((e) => console.warn('Tidying the Queue failed', e))
    // Also what failed earlier and is waiting for its retry
    const playlists = await db.videoPlaylists.filter((playlist) => !playlist.deleted).toArray()
    const waiting = [...follows.flatMap((item) => failureShown(failures.get(item.id))), ...playlists.flatMap((item) => failureShown(playlistFailures.get(item.id)))]
    errors = offlineMessage && offlineStreak > 1 ? [{ reason: offlineMessage }, ...waiting] : waiting
    only = undefined // asked again: a new follow, so everything
  } while (checkAgain)
}

// The videos of channels no longer followed: removeFollow takes them here, but not when another device
// removed the follow. Left there, they'd all come back if it's followed again, even "from today".
async function removeUnfollowed() {
  const ids = await db.transaction('rw', db.videoFollows, db.videos, async () => {
    const followed = new Set((await db.videoFollows.toArray()).filter((follow) => !follow.deleted).map(channelKey))
    const gone = (await db.videos.toArray()).filter((row) => !followed.has(channelKey(row))).map((row) => row.id)
    if (gone.length) await db.videos.bulkDelete(gone)
    return gone
  })
  if (ids.length) removeVideoAlerts(ids)
}

// Takes out of the Queue the videos this PC doesn't have (played from a note's link, or of a follow
// or playlist removed since): never shown there, they'd fill it up and push out real ones (it holds
// 200). The Queue is read first: a video is saved before it joins, so one added meanwhile stays.
async function tidyQueue() {
  const queued = queuedIds()
  if (!queued.length) return
  const here = await videosHere()
  leaveQueue(queued.filter((id) => !here.has(id)))
}

// How long between checks: every 15 minutes, longer once YouTube's daily quota would run out. A
// follow costs 1 unit when the Worker can say its list didn't change, 3 otherwise (a video still
// live, or a Worker from before that existed). Twitch has no such limit.
export function checkEvery(follows: VideoFollow[], marks: ListMarks) {
  const units = follows.reduce((sum, follow) => sum + (follow.platform !== 'youtube' ? 0 : marks[follow.id] ? 1 : 3), 0)
  return Math.max(SOONEST_CHECK, (units / YOUTUBE_UNITS_A_DAY) * DAY)
}

// Soon after the start, then see checkEvery. Looks every 5 minutes, so a PC waking up from sleep
// doesn't wait for the rest of the wait, and a follow that just arrived by sync (a reinstalled PC)
// gets its videos within minutes. A failed follow only retries itself: one channel that keeps
// failing mustn't make all the others use up the quota.
export function startVideoChecks() {
  let last = 0
  const tick = async () => {
    if (checking) return
    const follows = await db.videoFollows.filter((follow) => !follow.deleted).toArray()
    const now = Date.now()
    if (stoppedOffline || now - last >= checkEvery(follows, read<ListMarks>(LIST_MARKS_KEY, {}))) {
      last = now
      void checkVideos()
      return
    }
    const checked = read<Record<string, number>>(CHECKED_KEY, {})
    const due = follows.filter((follow) => {
      const failure = failures.get(follow.id)
      return failure ? failure.retryAt <= now : !checked[follow.id]
    })
    if (due.length) void checkVideos(due.map((follow) => follow.id))
  }
  const first = setTimeout(tick, 3000)
  const timer = setInterval(tick, 5 * 60 * 1000)
  return () => {
    clearTimeout(first)
    clearInterval(timer)
  }
}

// Whether a follow's rules keep this video. Title words or games: either one keeps it.
export function videoKept(follow: VideoFollow, video: VideoRow) {
  // i18n-ok
  if (follow.hideShorts && video.kind === 'short') return false
  if (follow.minMinutes && video.duration < follow.minMinutes * 60) return false
  const games = follow.onlyGames ?? []
  if (!games.length) return titleKept(follow, video.title)
  if (follow.exceptWords.length && !titleKept({ onlyWords: [], exceptWords: follow.exceptWords }, video.title)) return false
  return gamePlayed(games, video) || (follow.onlyWords.length > 0 && titleKept(follow, video.title))
}


// Whether one of these games is played in the video. Capitals and accents don't matter.
function gamePlayed(games: string[], video: VideoRow) {
  const wanted = new Set(games.map(titleKey))
  return (video.games ?? []).some((game) => wanted.has(titleKey(game.name)) || wanted.has(titleKey(game.shown)))
}


export const sameGame = (a: string, b: string) => titleKey(a) === titleKey(b)

// A mark's id, and so its file name in Dropbox, which lists names in lower case: YouTube's ids
// have capitals. A hash also keeps which videos out of the file names.
export const videoMarkId = (videoId: string) => alertMarkId(videoId)

// A playlist's video that joined the Queue by being started: once watched, the playlist's next one
// not watched yet takes its place (user: a series goes on without adding each episode)
// Gives back those that joined.
async function queueNextEpisodes(videoIds: string[]) {
  const episodes = videoIds.filter(joinedAlone)
  const joined: string[] = []
  if (!episodes.length) return joined
  const lists = await db.playlistVideos.toArray()
  for (const id of episodes) {
    // In several playlists: the first one with something left (a removed one can still be here)
    for (const list of lists.filter((other) => other.videos.some((video) => video.id === id))) {
      const next = await nextInPlaylist(list.id, id)
      if (!next) continue
      if (replaceInQueue(id, next.id)) joined.push(next.id)
      break
    }
  }
  return joined
}

// Gives back how to undo it. keepDay: ticked, but its "Last watched" stays (tickAgain).
async function saveMarks(videoIds: string[], change: Partial<VideoMark>, keepDay = false) {
  const ids = videoIds.map(videoMarkId)
  const now = Date.now()
  // In one go, so two changes at once (opened and watched) both stay
  const marks = await db.transaction('rw', db.videoMarks, async () => {
    const before = await db.videoMarks.bulkGet(ids)
    await db.videoMarks.bulkPut(ids.map((id, i) => ({ id, opened: false, watched: false, ...before[i], ...change, ...(change.watched && { watchedAt: keepDay ? watchedAtOf(before[i]) : now }), changedAt: undefined, updatedAt: now })))
    return before
  })
  const queued = queueNow()
  const joined = change.watched ? await queueNextEpisodes(videoIds) : []
  if (change.watched || change.cleared) leaveQueue(videoIds) // watched or removed: done with
  if (change.opened || change.watched || change.cleared) removeVideoAlerts(videoIds) // its pop-up card too
  changed()
  return async () => {
    await putMarksBack(ids, marks)
    if (change.watched || change.cleared) backInQueue(queued, videoIds, joined)
  }
}

// Undo: the marks as they were, at their place in Watched. A change like any other (synced), on top
// of what's saved now (its Dropbox revision stays).
async function putMarksBack(ids: string[], before: (VideoMark | undefined)[]) {
  await db.transaction('rw', db.videoMarks, async () => {
    const marks = await db.videoMarks.bulkGet(ids)
    const now = Date.now()
    await db.videoMarks.bulkPut(ids.map((id, i) => {
      const old = before[i]
      return {
        ...marks[i],
        id,
        opened: !!old?.opened,
        watched: !!old?.watched,
        cleared: old?.cleared,
        watchedAt: watchedAtOf(old),
        changedAt: old && (old.changedAt ?? old.updatedAt),
        updatedAt: now,
      }
    }))
  })
  changed()
}

// Watch one video's Watched mark; gives back how to stop
export function watchWatched(videoId: string, onChange: (watched: boolean) => void) {
  const subscription = liveQuery(() => db.videoMarks.get(videoMarkId(videoId))).subscribe({
    next: (mark) => onChange(!!mark?.watched),
    error: (error) => console.error('Video mark failed', error),
  })
  return () => subscription.unsubscribe()
}

export const markOpened = (videoId: string) => saveMarks([videoId], { opened: true })
export const setWatched = (videoId: string, watched: boolean) => saveMarks([videoId], { watched })
export const markAllWatched = (videoIds: string[]) => saveMarks(videoIds, { watched: true })
export const clearWatched = (videoIds: string[]) => saveMarks(videoIds, { cleared: true })
// Out of Rewatch, watched before (user, 2026-12-31): its ✓ back, as playing it again took it off, and first in
// Watched, which keeps it as long as one watched today (videoTidy.ts), or an old one would soon be deleted
export const tickAgain = (videoIds: string[]) => saveMarks(videoIds, { watched: true }, true)
export const watchedBefore = (video: { watched: boolean; watchedAt?: number }) => video.watched || !!video.watchedAt
// Out of Rewatch: one watched before goes to Watched, its ✓ back first so it never shows in To sort
// meanwhile; another to To sort. Gives back how to undo it.
export async function outOfRewatch(videos: (ShownVideo & { watched: boolean; watchedAt?: number })[]) {
  const seen = videos.filter(watchedBefore)
  const untick = seen.length ? await tickAgain(seen.map((video) => video.id)) : null
  const before = await Promise.all(videos.map(async (video) => ({ videoId: video.id, place: await moveToFolder(video, null) })))
  return async () => {
    await putPlacesBack(before)
    await untick?.()
  }
}
// Start over: not watched, not opened, from the beginning. "Last watched" stays (an
// older mark without watchedAt keeps the day of its tick). Gives back how to undo it.
export async function startOver(videoIds: string[]) {
  const positionsBack = forgetPositions(videoIds)
  const ids = videoIds.map(videoMarkId)
  const now = Date.now()
  const marks = await db.transaction('rw', db.videoMarks, async () => {
    const before = await db.videoMarks.bulkGet(ids)
    await db.videoMarks.bulkPut(ids.map((id, i) => ({ id, ...before[i], watchedAt: watchedAtOf(before[i]), watched: false, opened: false, changedAt: undefined, updatedAt: now })))
    return before
  })
  changed()
  return async () => {
    positionsBack()
    await putMarksBack(ids, marks)
  }
}

// One of Rewatch's opened again, or put in the Queue: a new viewing (user, 2026-12-31). It starts at the
// beginning, can stop partway and join the Queue, and its end is its new "Last watched".
export async function watchAgain<T extends { id: string; watched: boolean; again?: boolean }>(video: T): Promise<T> {
  if (!video.again || !video.watched) return video
  await startOver([video.id])
  return { ...video, watched: false }
}

// ---- The player's ⋯ menu: the open video in Rewatch or not (videoPlayer.ts) ----
type OpenVideo = Pick<VideoRow, 'id' | 'platform' | 'channelId' | 'url'>

// never: it can't go there (a song stays in Music, a playlist's video shows only in it). listed: in the
// lists, as useVideoFeed makes them; one played from a note's link or another POV isn't.
async function rewatchPlace(video: OpenVideo) {
  const id = videoMarkId(video.id)
  const [mark, place, row, added, follows, folders, playlists, lists] = await Promise.all([
    db.videoMarks.get(id),
    db.videoPlaces.get(id),
    db.videos.get(video.id),
    db.addedVideos.get(id),
    db.videoFollows.toArray(),
    db.videoFolders.toArray(),
    db.videoPlaylists.toArray(),
    db.playlistVideos.toArray(),
  ])
  const follow = follows.find((other) => !other.deleted && channelKey(other) === channelKey(video))
  const shownLists = new Set(playlists.filter((playlist) => !playlist.deleted).map((playlist) => playlist.id))
  const listed = !mark?.cleared && (!!added || (!!row && !!follow && videoKept(follow, row)))
  return {
    never: !!follow?.music || lists.some((list) => shownLists.has(list.id) && list.videos.some((episode) => episode.id === video.id)),
    listed,
    inside: listed && !!place?.folderId && inRewatch(liveFolders(withBuiltIn(folders))).has(place.folderId),
    watched: !!mark?.watched,
    watchedAt: watchedAtOf(mark),
    title: added?.title ?? row?.title ?? '',
    channel: follow?.name ?? added?.channel ?? '',
  }
}

// As the lists show it: what moveToFolder keeps of it
async function shownNow(video: OpenVideo) {
  const { title, channel, watched, watchedAt } = await rewatchPlace(video)
  return withBetterTitle({ id: video.id, platform: video.platform, channelId: video.channelId, title, channel, watched, watchedAt }, await betterTitles())
}

// Whether it's in Rewatch, each time that changes (null: it can't go there); gives back how to stop
export function watchRewatch(video: OpenVideo, onChange: (inside: boolean | null) => void) {
  const subscription = liveQuery(() => rewatchPlace(video)).subscribe({
    next: ({ never, inside }) => onChange(never ? null : inside),
    error: (error) => console.error('Rewatch place failed', error),
  })
  return () => subscription.unsubscribe()
}

// Into Rewatch; one in no list is added first (throws what to tell the user if it can't). Gives back how
// to undo it: in the folder it was in, or in no list again.
export async function intoRewatch(video: OpenVideo) {
  const { listed } = await rewatchPlace(video)
  if (!listed) await addOrFindVideo(video.url)
  const place = await moveToFolder(await shownNow(video), REWATCH)
  return async () => {
    await putPlacesBack([{ videoId: video.id, place }])
    if (!listed) await clearWatched([video.id])
  }
}

// Gives back whether it's in Watched now (else in To sort)
export async function leaveRewatch(video: OpenVideo) {
  const shown = await shownNow(video)
  await outOfRewatch([shown])
  return watchedBefore(shown)
}

export interface FeedVideo extends VideoRow {
  followId: string // its channel's follow; added videos of a channel not followed share their own
  channel: string
  channelIcon: string | null
  opened: boolean
  watched: boolean
  folderId: string | null // the folder it shows in; null = the main list
  filed?: VideoPlace['filed'] // that folder filed it by itself, and why (videoFiling.ts)
  watchedAt?: number // last marked as watched
  again?: boolean // one of Rewatch's (not a playlist's): never shown as watched, played again from its start (watchAgain)
  music: boolean // of a follow marked as music: in the Music list only
  originalTitle?: string // YouTube's title, when DeArrow's better one is shown (videoTitles.ts)
  added?: boolean // added by its link, even of a followed channel
  addedAt: number // when it came into the list: added by its link, else when it came out (To watch's months)
}

// Older marks don't have watchedAt: their last change was the tick
const watchedAtOf = (mark: VideoMark | undefined) => mark?.watchedAt ?? (mark?.watched ? mark.updatedAt : undefined)

// Which channel a video or follow is of, whether it's followed or not (folders: videoFolders.ts)
export const channelKey = (of: { platform: string; channelId: string }) => `${of.platform} ${of.channelId}` // i18n-ok

// ---------- Playlists (videoPlaylists.ts) ----------

let forcePlaylists = false // Check for new videos was clicked: not only those due today

// Check for new videos, clicked: playlists too, even if they were read today
export function checkVideosNow() {
  forcePlaylists = true
  return checkVideos()
}

// ---------- Added by link ----------

// The Worker's answers (not shown themselves) and what to say
const ADD_VIDEO_ERRORS: Record<string, () => string> = {
  'not-a-video': () => t('This isn’t a video’s link. Paste the address of a YouTube or Twitch video.'),
  'channel-link': () => t('This is a channel’s link. To get its videos, use Add a follow.'),
  'video-live': () => t('This video is still live. You can add it once it’s finished.'), // an older Worker
  'video-upcoming': () => t('This video hasn’t started yet. You can add it once it’s live.'),
  'video-not-found': () => t('No video found at this link. It may be private or deleted.'),
}

export const addedFollowId = (follow: VideoFollow | undefined, platform: string, channelId: string) =>
  follow?.id ?? `added-${platform}-${channelId}` // i18n-ok

// Puts one video in To watch, whatever its channel's rules say: you asked for this one. Gives back
// the followId it's listed under and the video to play. Already in a list: nothing changes, and
// already says which (playlistId: the playlist it's in). Throws what to tell the user if it can't,
// with the Worker's answer as its code.
// A video's link looked up, without saving anything (a note's link plays it as it is): what the
// player needs, and the playlist it's in, if any. Throws like addOrFindVideo.
export async function findVideo(link: string) {
  const { video, playlistId } = await addOrFindVideo(link, false)
  return { video, playlistId }
}

export async function addOrFindVideo(link: string, add = true) {
  const response = await igdbProxyFetch('video/one', JSON.stringify({ link: link.trim() }), 15_000)
  const answer = await response.json().catch(() => null)
  if (!response.ok || !answer?.video) {
    const problem = ADD_VIDEO_ERRORS[answer?.error]
    const message = problem ? problem() : t('Couldn’t add this video: {error}', { error: answer?.error ?? response.status })
    throw Object.assign(new Error(message), { code: String(answer?.error ?? '') })
  }
  const { platform, channel, video } = answer
  const videoId = `${platform}-${video.id}`
  const id = videoMarkId(videoId)
  const [mark, added, row, follows, playlists, lists] = await Promise.all([
    db.videoMarks.get(id),
    db.addedVideos.get(id),
    db.videos.get(videoId),
    db.videoFollows.toArray(),
    db.videoPlaylists.toArray(),
    db.playlistVideos.toArray(),
  ])
  const follow = follows.find((other) => !other.deleted && other.platform === platform && other.channelId === channel.id)
  const followId = addedFollowId(follow, platform, channel.id)
  const playable = { id: videoId, platform, title: video.title, channelId: channel.id, url: video.url, thumbnail: video.thumbnail as string | null, watched: !!mark?.watched, duration: video.duration, live: !!video.live, music: !!follow?.music }
  const channelName: string = channel.name
  // A playlist's videos show only in it
  const livePlaylists = new Set(playlists.filter((playlist) => !playlist.deleted).map((playlist) => playlist.id))
  const playlistId = lists.find((list) => livePlaylists.has(list.id) && list.videos.some((episode) => episode.id === videoId))?.id
  if (playlistId) return { followId, channel: channelName, channelIcon: channel.icon as string | null, video: playable, already: 'playlist' as const, playlistId }
  if (!mark?.cleared && (added || (row && follow && videoKept(follow, row)))) {
    return { followId, channel: channelName, channelIcon: channel.icon as string | null, video: playable, already: mark?.watched ? ('watched' as const) : ('towatch' as const) }
  }
  if (!add) return { followId, channel: channelName, channelIcon: channel.icon as string | null, video: playable, already: null }
  await putAdded(platform, channel, video, added, mark)
  return { followId, channel: channelName, channelIcon: channel.icon as string | null, video: { ...playable, watched: false }, already: null, undo: outOfLists(videoId, mark, true) }
}

// Saves a video among the added ones: it shows in To watch
async function putAdded(platform: VideoFollow['platform'], channel: VideoChannel, video: ListedVideo, added: AddedVideo | undefined, mark: VideoMark | undefined) {
  const videoId = `${platform}-${video.id}`
  const fields: AddedVideo = {
    ...added,
    id: videoMarkId(videoId),
    videoId,
    platform,
    channelId: channel.id,
    channel: channel.name,
    channelIcon: channel.icon,
    kind: video.kind,
    title: video.title,
    url: video.url,
    thumbnail: video.thumbnail,
    published: Date.parse(video.published),
    duration: video.duration,
    gone: false,
    live: true,
    ...(video.keep && { keep: video.keep }),
    updatedAt: Date.now(),
  }
  if (!video.live) delete fields.live
  await db.addedVideos.put(fields)
  // Seen before: it goes back to To watch, also if it was cleared
  if (mark) await saveMarks([videoId], { cleared: false, watched: false })
  changed()
}

// A video of a channel's latest ones (videoChannel.ts) put in the lists, or back in To watch when
// it was watched (inLists). Gives back how to undo it: its mark as it was, or out of the lists.
export async function addLatest(channel: VideoChannel, video: ListedVideo, inLists: boolean) {
  const videoId = `${channel.platform}-${video.id}`
  const id = videoMarkId(videoId)
  const [added, mark] = await Promise.all([db.addedVideos.get(id), db.videoMarks.get(id)])
  if (inLists) await saveMarks([videoId], { watched: false })
  else await putAdded(channel.platform, channel, video, added, mark)
  return outOfLists(videoId, mark, !inLists)
}

// How to undo a video put in the lists: its mark as it was, and out of them if it was new there
const outOfLists = (videoId: string, mark: VideoMark | undefined, wasNew: boolean) => async () => {
  const id = videoMarkId(videoId)
  leaveQueue([videoId])
  await db.transaction('rw', db.videoMarks, async () => {
    const now = await db.videoMarks.get(id)
    await db.videoMarks.put({ opened: false, watched: false, ...mark, ...(wasNew && { cleared: true }), id, updatedAt: Date.now(), syncedRev: now?.syncedRev, syncedUpdatedAt: now?.syncedUpdatedAt })
  })
  changed()
}

// A video added by its link, dragged out of the Queue back loose: it shows first among them, as if
// added now (user, 2026-11-30), or it could land far down, out of sight
export async function addedFirst(videoId: string) {
  const id = videoMarkId(videoId)
  if (!(await db.addedVideos.get(id))) return
  await db.addedVideos.update(id, { updatedAt: Date.now() })
  changed()
}

// What the Video tab shows, newest first. undefined while loading.
export function useVideoFeed() {
  const deArrow = useDeArrow()
  const feed = useLiveQuery(async () => {
    const [allFollows, rows, added, marks, allFolders, places, allPlaylists, playlistLists, better] = await Promise.all([
      db.videoFollows.toArray(),
      db.videos.toArray(),
      db.addedVideos.toArray(),
      db.videoMarks.toArray(),
      db.videoFolders.toArray(),
      db.videoPlaces.toArray(),
      db.videoPlaylists.toArray(),
      db.playlistVideos.toArray(),
      betterTitles(),
    ])
    const follows = allFollows.filter((follow) => !follow.deleted).sort((a, b) => a.name.localeCompare(b.name))
    const followOf = new Map(follows.map((follow) => [channelKey(follow), follow]))
    const markOf = new Map(marks.map((mark) => [mark.id, mark]))
    const folders = liveFolders(withBuiltIn(allFolders))
    const folderIds = new Set(folders.map((folder) => folder.id))
    const rewatchIds = inRewatch(folders)
    const musicIds = inMusic(folders)
    const placeOf = new Map(places.map((place) => [place.id, place]))
    const addedIds = new Set(added.map((video) => video.videoId))
    const playlistRows = allPlaylists.filter((playlist) => !playlist.deleted).sort((a, b) => a.name.localeCompare(b.name))
    const listOf = new Map(playlistLists.map((list) => [list.id, list.videos]))
    const episodes = playlistRows.flatMap((playlist) => listOf.get(playlist.id) ?? [])
    // A video in a playlist shows there, not also in the main list
    const inPlaylist = new Set(episodes.map((video) => video.id))
    const listed: (Omit<FeedVideo, 'opened' | 'watched' | 'folderId' | 'music' | 'addedAt'> & { sortAt: number })[] = [
      ...rows.flatMap((video) => {
        const follow = followOf.get(channelKey(video))
        if (!follow || addedIds.has(video.id) || !videoKept(follow, video)) return []
        return [{ ...withBetterTitle(video, better), followId: follow.id, channel: follow.name, channelIcon: follow.icon, sortAt: video.published }]
      }),
      // By the day it was added, or an old video would sink to the bottom unseen
      ...added.map(({ videoId, updatedAt, syncedRev: _r, syncedUpdatedAt: _u, ...video }) => {
        const follow = followOf.get(channelKey(video))
        return {
          ...withBetterTitle({ ...video, id: videoId }, better),
          followId: addedFollowId(follow, video.platform, video.channelId),
          channel: follow?.name ?? video.channel,
          channelIcon: follow ? follow.icon : video.channelIcon,
          added: true,
          sortAt: updatedAt,
        }
      }),
    ]
    const videos = listed
      .flatMap((video) => {
        const id = videoMarkId(video.id)
        const mark = markOf.get(id)
        const place = placeOf.get(id)
        // A music video only in Music's folders, any other never there (the follow changed since)
        const music = !!followOf.get(channelKey(video))?.music
        const folderId = place?.folderId && folderIds.has(place.folderId) && musicIds.has(place.folderId) === music ? place.folderId : null
        return mark?.cleared || inPlaylist.has(video.id) ? [] : [{ ...video, addedAt: video.sortAt, music, opened: !!mark?.opened, watched: !!mark?.watched, watchedAt: watchedAtOf(mark), folderId, filed: folderId ? place?.filed : undefined, ...(!music && folderId && rewatchIds.has(folderId) && { again: true }) }]
      })
      .sort((a, b) => b.sortAt - a.sortAt || a.id.localeCompare(b.id))
    // Music: new songs, until ticked (which clears them); never in the other lists. They count.
    const music = videos.filter((video) => video.music && !video.watched)
    // Rewatch's videos stay there, watched or not, and never count
    const rewatch = videos.filter((video) => !video.music && video.folderId && rewatchIds.has(video.folderId))
    const others = videos.filter((video) => !video.music && (!video.folderId || !rewatchIds.has(video.folderId)))
    const toWatch = others.filter((video) => !video.watched)
    // Only what came after a playlist was added counts, or a long one would fill the count for good
    const counted = new Set(playlistRows.filter((playlist) => !playlist.folderId || !rewatchIds.has(playlist.folderId)).flatMap((playlist) => listOf.get(playlist.id) ?? []).map((video) => video.id))
    const newInPlaylists = new Set(episodes.filter((video) => {
      if (!counted.has(video.id)) return false
      const mark = markOf.get(videoMarkId(video.id))
      return video.later && hasDot(video) && !mark?.opened && !mark?.watched
    }).map((video) => video.id))
    // The list buttons' counts; the Video tab's is their sum (user, 2026-11-20). Only what was
    // missed: brought by a follow, not opened, not in the Queue (user, 2026-11-23). A video added
    // by hand never counts. The Queue is left out below (it isn't in the database).
    // Only those still showing the blue New dot (user, 2026-12-12: a dot cleared by resting on it
    // left the count up)
    const unopened = (list: FeedVideo[]) => list.filter((video) => hasDot(video) && !video.opened && !video.gone && !addedIds.has(video.id)).map((video) => video.id)
    const newToWatchIds = [...unopened(toWatch), ...newInPlaylists]
    const newMusicIds = unopened(music)
    const suggestFolders = suggestionFolders(allFolders)
    return {
      follows,
      folders,
      toWatch,
      rewatch,
      music,
      // Watched last on top: its mark's last change is when it was marked (or opened again)
      watched: others
        .filter((video) => video.watched)
        .map((video) => {
          const mark = markOf.get(videoMarkId(video.id))
          return { video, at: mark?.changedAt ?? mark?.updatedAt ?? 0 }
        })
        .sort((a, b) => b.at - a.at)
        .map(({ video }) => video),
      playlists: playlistRows.map((playlist) => ({
        playlist,
        videos: playOrder(listOf.get(playlist.id) ?? [], playlist).map(({ later: _later, ...video }): FeedVideo => {
          const mark = markOf.get(videoMarkId(video.id))
          return { ...withBetterTitle(video, better), addedAt: video.published, gone: false, followId: playlist.id, channelIcon: followOf.get(channelKey(video))?.icon ?? null, music: false, opened: !!mark?.opened, watched: !!mark?.watched, watchedAt: watchedAtOf(mark), folderId: null }
        }),
      })),
      newToWatchIds,
      newMusicIds,
      // What each folder has learned, for the suggestions in To sort (videoSuggest.ts)
      suggest: learn(suggestFolders, teachersOf(places), putBackOf(places)),
      // Those that may be suggested, for a folder's Edit window
      suggestFolders,
    }
  }, [deArrow])
  // DeArrow's titles: what's left to watch first, Watched last. Each answer saved redraws the list,
  // which runs this again: only what's still missing or old is asked.
  useEffect(() => {
    if (!feed || !deArrow) return
    const original = (video: FeedVideo) => ({ id: video.id, title: video.originalTitle ?? video.title, published: video.published })
    void askTitles([...feed.toWatch, ...feed.music, ...feed.rewatch, ...feed.playlists.flatMap((list) => list.videos), ...feed.watched].map(original))
  }, [feed, deArrow])
  const queue = useQueue()
  return useMemo(() => {
    if (!feed) return feed
    const queued = new Set(queue.map((entry) => entry.id))
    const missed = (ids: string[]) => ids.filter((id) => !queued.has(id)).length
    const newToWatch = missed(feed.newToWatchIds)
    const newMusic = missed(feed.newMusicIds)
    return { ...feed, newToWatch, newMusic, newCount: newToWatch + newMusic }
  }, [feed, queue])
}
