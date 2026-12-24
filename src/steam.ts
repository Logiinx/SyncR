import { useLiveQuery } from 'dexie-react-hooks'
import { decimal, t, textKey, type TextKey } from './i18n'
import { changed, db, setGameStatus, updateGame, type Game, type SteamStats } from './db'
import { igdbProxyFetch, isComplete, loadConnection } from './igdb'
import { steamRefs } from './prices'
import { read, write } from './localState'
import { caughtUp } from './autoSync'

// Your Steam account (Settings → Games), through our proxy's /steam/… routes
// (proxy/igdb-worker.js, which holds the Steam key; owner only). Used for hours played and
// achievements ("100%") and the import of your Steam games.

export interface SteamProfile {
  link: string // as typed: a profile link, the long number or the custom name
  steamId?: string // found by the last check that worked (empty until then)
  name?: string // the profile's name, for "Connected as …"
}

const SETTING = 'steam-profile' // lower case: Dropbox lists file names in lower case

export async function loadSteamProfile(): Promise<SteamProfile> {
  const row = await db.settings.get(SETTING)
  return (row?.value as SteamProfile | undefined) ?? { link: '' }
}

// Keeps what sync knows about the last synced version (syncedRev, …)
export async function saveSteamProfile(profile: SteamProfile) {
  const change = { value: profile, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  changed()
}

// For the UI: the profile, updated when it changes (also from sync). undefined while loading.
export function useSteamProfile() {
  return useLiveQuery(loadSteamProfile, [])
}

async function steamApi<T>(path: string, body: object, timeoutMs = 20_000): Promise<T> {
  const response = await igdbProxyFetch(`steam/${path}`, JSON.stringify(body), timeoutMs)
  const answer = await response.json().catch(() => null)
  if (!response.ok || answer?.error) {
    const known = PROXY_ERRORS.find((text) => text === answer?.error)
    throw new Error(known ? t(known) : answer?.error ?? t('Steam failed ({status})', { status: response.status }))
  }
  // Cut halfway, or a page instead (a hotel's Wi-Fi sign-in): nothing in it, not "no games"
  if (!answer) throw new Error(t('Could not reach SyncR’s proxy (offline, or wrong address?)'))
  return answer
}
// The proxy's own errors you can do something about (the others, about its settings, stay in English)
const PROXY_ERRORS: TextKey[] = [textKey('Steam profile not found'), textKey('Steam is only for the owner of this proxy')]

// Settings' check: the account behind what was typed. games = how many it owns, null when its
// game details are private (then nothing else works).
export const checkSteamProfile = (link: string) =>
  steamApi<{ steamId: string; name: string | null; games: number | null }>('profile', { profile: link })

// The same, and its id and name saved with the link, unless another one was typed meanwhile
export async function connectSteam(link: string) {
  const { steamId, name: shown, games } = await checkSteamProfile(link)
  const name = shown ?? steamId
  const saved = await loadSteamProfile()
  if (saved.link === link && (saved.steamId !== steamId || saved.name !== name)) await saveSteamProfile({ link, steamId, name })
  return { steamId, name, games }
}

// The account's id. A link whose check never finished (Settings closed right after pasting it,
// offline) is checked now.
async function steamAccount() {
  const { link, steamId } = await loadSteamProfile()
  return steamId || !link ? steamId : (await connectSteam(link)).steamId
}

// ---------- Hours played and achievements ----------

const REFRESH_EVERY = 24 * 60 * 60 * 1000
const RETRY_AFTER = 60 * 60 * 1000 // after a failed daily refresh
const REFRESHED_KEY = 'syncr.steamRefreshedAt' // per device
const OWNED_MS = 10 * 60_000 // the owned list is kept a few minutes (game windows opened in a row)
const ACHIEVEMENTS_PER_ASK = 40 // the proxy's limit

export interface OwnedGame {
  appId: number
  name: string
  minutes: number // played
}

let owned: { steamId: string; games: OwnedGame[]; time: number } | null = null

// The games the account owns; null when its game details are private
export async function ownedGames(steamId: string) {
  if (owned?.steamId === steamId && Date.now() - owned.time < OWNED_MS) return owned.games
  const answer = await steamApi<{ games?: OwnedGame[]; private?: boolean }>('owned', { steamId })
  if (!answer.games) return null
  owned = { steamId, games: answer.games, time: Date.now() }
  return owned.games
}

async function ownedMinutes(steamId: string) {
  const games = await ownedGames(steamId)
  return games && new Map(games.map((g) => [g.appId, g.minutes]))
}

export const isHundred = (stats?: SteamStats) => !!stats?.total && stats.done === stats.total

// Hours played and achievements of these games (all Playing and Library games when none are
// given) that you own on Steam, saved on each game when they changed. Reaching 100% switches
// Completed on (once: unticked later, it stays off). Quietly does nothing when it can't.
// Answer: 'off' (no Steam profile or proxy), 'failed' or 'done'.
export async function updateSteamStats(only?: Game[]): Promise<'off' | 'failed' | 'done'> {
  try {
    if (!isComplete(await loadConnection())) return 'off'
    const steamId = await steamAccount()
    if (!steamId) return 'off'
    const games = only ?? (await db.games.filter((g) => !g.deleted && (g.status === 'playing' || g.status === 'library')).toArray())
    if (games.length === 0) return 'done'
    const minutes = await ownedMinutes(steamId)
    if (!minutes) return 'failed' // private game details
    const refs = await steamRefs(games.map((g) => g.igdbId))
    const mine = games
      .map((game) => ({ game, appId: refs.get(game.igdbId)?.kind === 'app' ? refs.get(game.igdbId)!.id : undefined }))
      .filter((g): g is { game: Game; appId: number } => g.appId !== undefined && minutes.has(g.appId))
    let ready: boolean | undefined // synced, asked once and only if a game reached 100%
    for (let i = 0; i < mine.length; i += ACHIEVEMENTS_PER_ASK) {
      const batch = mine.slice(i, i + ACHIEVEMENTS_PER_ASK)
      const achievements = await steamApi<Record<string, { done: number; total: number } | null>>('achievements', {
        steamId,
        appIds: batch.map((g) => g.appId),
      })
      for (const { game, appId } of batch) {
        // No answer for a game that had achievements (Steam hiccup): keep the last count
        const before = game.steamStats
        const got = achievements[appId] ?? (before?.total ? { done: before.done!, total: before.total } : null)
        const stats: SteamStats = { minutes: minutes.get(appId)!, ...(got && { done: got.done, total: got.total }) }
        if (before && before.minutes === stats.minutes && before.done === stats.done && before.total === stats.total) continue
        // Reaching 100% ticks Completed: an edit, synced. Otherwise saved without counting as an
        // edit (same updatedAt), so it never beats a real change from the other device in sync;
        // each device gets its own stats from Steam.
        if (isHundred(stats) && !isHundred(before)) {
          ready ??= await caughtUp()
          if (!ready) continue // the next look tries again
          const now = await db.games.get(game.id)
          if (now && !now.deleted && !isHundred(now.steamStats)) await updateGame(game.id, { steamStats: stats, completed: true, ending: undefined })
        } else await db.games.update(game.id, { steamStats: stats })
      }
    }
    return 'done'
  } catch (e) {
    console.warn('Steam stats failed', e)
    return 'failed'
  }
}

// Once a day per device (games.ts: after a sync, like the game refresh). Not set up: asks again
// at the next sync (it may be set up meanwhile); failed: again in an hour.
export async function refreshSteamStats() {
  if (Date.now() < read<number>(REFRESHED_KEY, 0) + REFRESH_EVERY) return
  const before = read<number>(REFRESHED_KEY, 0)
  write(REFRESHED_KEY, Date.now()) // no second run while this one is going
  const result = await updateSteamStats()
  if (result === 'off') write(REFRESHED_KEY, before)
  if (result === 'failed') write(REFRESHED_KEY, Date.now() - REFRESH_EVERY + RETRY_AFTER)
}

// Playing games: hours and achievements every 10 minutes (games.ts, with the release day check)
// and when Games opens if the last look is over 5 minutes old (GamesView.tsx). Always a fresh
// owned list (hours), not the one kept for game windows. ~3 requests each: far below Steam's limit.
const PLAYING_EVERY = 10 * 60_000
export const PLAYING_ON_OPEN = 5 * 60_000
let playingAt = 0
let playingRunning = false
export async function refreshPlaying(minAge = PLAYING_EVERY) {
  if (playingRunning || Date.now() - playingAt < minAge - 30_000) return // a timer a bit early still counts
  playingRunning = true
  playingAt = Date.now()
  try {
    const games = await db.games.filter((g) => !g.deleted && g.status === 'playing').toArray()
    if (games.length === 0) return
    owned = null
    await updateSteamStats(games)
  } finally {
    playingRunning = false
  }
}

// ---------- Move games based on Steam (Settings → Games, synced) ----------

const FOLLOW_SETTING = 'steam-follow'
const FOLLOW_EVERY = 30 * 60_000 // at most this often per device
const FOLLOWED_KEY = 'syncr.steamFollowedAt' // per device
const STARTED_MINUTES = 60 // played this much more since it got to Not started = started

export async function loadSteamFollow() {
  return (await db.settings.get(FOLLOW_SETTING))?.value === true
}

export async function saveSteamFollow(on: boolean) {
  const change = { value: on, updatedAt: Date.now() }
  if (!(await db.settings.update(FOLLOW_SETTING, change))) await db.settings.put({ name: FOLLOW_SETTING, ...change })
  changed()
}

export const useSteamFollow = () => useLiveQuery(loadSteamFollow, [])

// With the setting on: a To buy game you own on Steam goes to Not started ("Owned on Steam"); an Up
// next game played 1 h more on Steam than when it got there goes to Playing ("Started on
// Steam"). Both show a line at the top of Games (movedBy). Out of To buy only once per game
// (steamMoved): put back there by hand, e.g. to watch an edition's price, it stays. The first time
// a Not started game is seen, its minutes are noted (not an edit, like the stats), so hours played before don't count.
// Every 10 min with the release day check (games.ts), at most every 30 min. Quietly does nothing
// when it can't.
export async function followSteam(force = false) {
  if (!force && Date.now() < read<number>(FOLLOWED_KEY, 0) + FOLLOW_EVERY) return
  try {
    if (!(await loadSteamFollow())) return
    if (!isComplete(await loadConnection())) return
    const steamId = await steamAccount()
    if (!steamId) return
    const games = await db.games.filter((g) => !g.deleted && (g.status === 'tobuy' || g.status === 'upnext')).toArray()
    write(FOLLOWED_KEY, Date.now())
    if (games.length === 0) return
    const minutes = await ownedMinutes(steamId)
    if (!minutes) return // private game details
    const refs = await steamRefs(games.map((g) => g.igdbId))
    const moves: { game: Game; played: number }[] = []
    for (const game of games) {
      const ref = refs.get(game.igdbId)
      const played = ref?.kind === 'app' ? minutes.get(ref.id) : undefined
      if (played === undefined) continue // not owned on Steam
      if (game.status === 'tobuy' && game.steamMoved) continue // you put it back there
      if (game.status === 'tobuy') moves.push({ game, played })
      else if (game.upNextMinutes === undefined) await db.games.update(game.id, { upNextMinutes: played })
      else if (played >= game.upNextMinutes + STARTED_MINUTES) moves.push({ game, played })
    }
    if (moves.length === 0 || !(await caughtUp())) return
    for (const { game, played } of moves) {
      // Moved or removed meanwhile, here or on the other device: that stays
      const now = await db.games.get(game.id)
      if (!now || now.deleted || now.status !== game.status || now.statusAt !== game.statusAt) continue
      if (game.status === 'tobuy') {
        await setGameStatus(game.id, 'upnext')
        await updateGame(game.id, { movedBy: 'bought', steamMoved: true })
        await db.games.update(game.id, { upNextMinutes: played })
      } else {
        await setGameStatus(game.id, 'playing')
        await updateGame(game.id, { movedBy: 'started' })
        await updateSteamStats([{ ...game, status: 'playing' }]) // hours and achievements for its card
      }
    }
  } catch (e) {
    console.warn('Following Steam failed', e)
  }
}

// "42 h played", "4.5 h played", "35 min played"
export const playedText = (minutes: number) => t('{time} played', { time: playedTime(minutes) })

// "42 h", "4.5 h", "35 min"
export function playedTime(minutes: number) {
  if (minutes < 60) return `${minutes} min`
  const hours = minutes / 60
  return `${hours < 10 ? decimal(hours, 1).replace(/[.,]0$/, '') : Math.round(hours)} h`
}

// ---------- Skipped in the import (SteamImport.tsx) ----------

// Steam games left unticked in an import: hidden next time ("Show skipped" brings them back).
// Synced, so both devices skip the same.
const SKIPPED_SETTING = 'steam-skipped'

export async function loadSkipped(): Promise<number[]> {
  return ((await db.settings.get(SKIPPED_SETTING))?.value as number[] | undefined) ?? []
}

export async function saveSkipped(appIds: number[]) {
  const change = { value: appIds, updatedAt: Date.now() }
  if (!(await db.settings.update(SKIPPED_SETTING, change))) await db.settings.put({ name: SKIPPED_SETTING, ...change })
  changed()
}
