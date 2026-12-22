import { useEffect, useState } from 'react'
import { t, textKey, type TextKey } from './i18n'
import { db, type GameExtrasRow } from './db'
import { igdb, isComplete, loadConnection } from './igdb'
import { gameId } from './games'

// Extra details shown in the game windows (GameDialog.tsx, GamePreview.tsx): developer,
// publisher, game modes and a trailer. A list game's are saved on this device (db.gameExtras, not
// synced), loaded ahead at start-up and asked again after a week (user's choice, 2026-12-16: the
// window opens complete). A game not in the list (Calendar, search): loaded when the mouse rests on
// it or its window opens, kept in memory only.

export interface GameExtras {
  developers: string[]
  publishers: string[]
  modes: string[] // in IGDB's English: "Single player", "Co-operative"… (shown with modeNames)
  trailer?: { id: string; name: string } // a YouTube video id
}

interface IgdbExtras {
  id: number
  involved_companies?: { company?: { name: string }; developer: boolean; publisher: boolean }[]
  game_modes?: { name: string }[]
  videos?: { id: number; name?: string; video_id: string }[]
}

const MAX_COMPANIES = 3 // big games list many regional publishers
const PAGE = 500 // IGDB's maximum per request
const AGAIN_AFTER = 7 * 86_400_000
const REST_MS = 250 // the mouse resting on a game before its details load (not while just passing over)
// i18n-ok
const FIELDS = 'id, involved_companies.company.name, involved_companies.developer, involved_companies.publisher, game_modes.name, videos.video_id, videos.name'

// All of IGDB's modes (checked 2026-12-22)
const MODES: TextKey[] = [
  textKey('Single player'),
  textKey('Multiplayer'),
  textKey('Co-operative'),
  textKey('Split screen'),
  textKey('Massively Multiplayer Online (MMO)'),
  textKey('Battle Royale'),
]

// "Un joueur, Coopération". A mode IGDB adds later stays in English.
export const modeNames = (modes: string[]) =>
  modes
    .map((mode) => {
      const text = MODES.find((name) => name === mode)
      return text ? t(text) : mode
    })
    .join(', ')

// The newest video with "trailer" in its name (IGDB ids grow over time), else the newest video
function pickTrailer(videos: IgdbExtras['videos'] = []) {
  const newestFirst = [...videos].sort((a, b) => b.id - a.id)
  const video = newestFirst.find((v) => /trailer/i.test(v.name ?? '')) ?? newestFirst[0]
  return video && { id: video.video_id, name: video.name || t('Trailer') }
}

function toExtras(game: IgdbExtras | undefined): GameExtras {
  const companies = (role: 'developer' | 'publisher') =>
    (game?.involved_companies ?? [])
      .filter((c) => c[role] && c.company)
      .map((c) => c.company!.name)
      .slice(0, MAX_COMPANIES)
  return {
    developers: companies('developer'),
    publishers: companies('publisher'),
    modes: (game?.game_modes ?? []).map((m) => m.name),
    trailer: pickTrailer(game?.videos),
  }
}

// Several games in one request (up to PAGE), by IGDB id. A game IGDB doesn't send back gets empty details.
async function fetchExtras(igdbIds: number[]) {
  const games = await igdb<IgdbExtras>('games', `fields ${FIELDS}; where id = (${igdbIds.join(',')}); limit ${PAGE};`) // i18n-ok
  const byId = new Map(games.map((game) => [game.id, game]))
  return new Map(igdbIds.map((id) => [id, toExtras(byId.get(id))]))
}

const known = new Map<number, GameExtras>() // shown right away: saved ones (filled at start-up) and this session's
const loading = new Map<number, Promise<GameExtras>>()
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())

const toRow = (igdbId: number, extras: GameExtras, checkedAt = Date.now()): GameExtrasRow => ({ id: gameId(igdbId), ...extras, checkedAt })
const fromRow = ({ developers, publishers, modes, trailer }: GameExtrasRow): GameExtras => ({ developers, publishers, modes, trailer })

const listGame = (igdbId: number) => db.games.get(gameId(igdbId)).then((game) => !!game && !game.deleted)

// One game, not known yet: from the device's database, else IGDB (saved when the game is in the list)
function loadExtras(igdbId: number) {
  let extras = loading.get(igdbId)
  if (!extras) {
    extras = (async () => {
      const saved = await db.gameExtras.get(gameId(igdbId))
      if (saved) return fromRow(saved)
      const connection = await loadConnection()
      if (!isComplete(connection)) throw new Error('No game search') // i18n-ok
      const fetched = (await fetchExtras([igdbId])).get(igdbId)!
      if (await listGame(igdbId)) await db.gameExtras.put(toRow(igdbId, fetched))
      return fetched
    })()
    extras.then((result) => {
      known.set(igdbId, result)
      tell()
    }, () => {})
    extras.catch(() => {}).finally(() => loading.delete(igdbId)) // failed (offline…): tried again next time
    loading.set(igdbId, extras)
  }
  return extras
}

// The mouse resting on a game that isn't in the list (Calendar, search results): its details load
// ahead, so its window opens complete. Spread on the game's row or tile; nothing on a phone (no hover).
let restTimer = 0 // one for all: the mouse rests on one game at a time
export function preloadOnRest(igdbId: number) {
  return {
    onMouseEnter: () => {
      window.clearTimeout(restTimer)
      if (!known.has(igdbId)) restTimer = window.setTimeout(() => void loadExtras(igdbId).catch(() => {}), REST_MS)
    },
    onMouseLeave: () => window.clearTimeout(restTimer),
  }
}

let running = false
let again = false

// Every list game's details: the saved ones into memory, the missing or week-old ones from IGDB
// (one request per 500 games), and the ones of games no longer in the list removed. Called after
// each game refresh (start-up, sync) and when a game is added.
export async function refreshGameExtras() {
  if (running) {
    again = true
    return
  }
  running = true
  try {
    do {
      again = false
      const [games, rows] = await Promise.all([db.games.filter((game) => !game.deleted).toArray(), db.gameExtras.toArray()])
      const kept = new Set(games.map((game) => game.id))
      await db.gameExtras.bulkDelete(rows.filter((row) => !kept.has(row.id)).map((row) => row.id))
      const saved = new Map(rows.map((row) => [row.id, row]))
      for (const game of games) {
        const row = saved.get(game.id)
        if (row && !known.has(game.igdbId)) known.set(game.igdbId, fromRow(row))
      }
      // Added after its window was seen this session: saved from memory, no need to ask again
      const fromMemory = games.filter((game) => !saved.has(game.id) && known.has(game.igdbId))
      await db.gameExtras.bulkPut(fromMemory.map((game) => toRow(game.igdbId, known.get(game.igdbId)!)))
      const now = Date.now()
      const due = games.filter((game) => {
        const row = saved.get(game.id)
        return row ? now - row.checkedAt > AGAIN_AFTER : !known.has(game.igdbId)
      })
      tell()
      if (!due.length || !isComplete(await loadConnection())) continue
      for (let start = 0; start < due.length; start += PAGE) {
        const ids = due.slice(start, start + PAGE).map((game) => game.igdbId)
        const fetched = await fetchExtras(ids)
        const checkedAt = Date.now()
        await db.gameExtras.bulkPut(ids.map((id) => toRow(id, fetched.get(id)!, checkedAt)))
        ids.forEach((id) => known.set(id, fetched.get(id)!))
        tell()
      }
    } while (again)
  } catch (e) {
    console.warn('Game details refresh failed', e) // offline…: the saved ones still show, asked again next refresh
  } finally {
    running = false
  }
}

// undefined while loading, null when there's nothing to show (game search not set up, offline)
export function useGameExtras(igdbId: number): GameExtras | null | undefined {
  const [extras, setExtras] = useState<GameExtras | null | undefined>(() => known.get(igdbId))
  useEffect(() => {
    let current = true
    const update = () => current && known.has(igdbId) && setExtras(known.get(igdbId))
    listeners.add(update) // a refresh brought newer ones
    setExtras(known.get(igdbId))
    if (!known.has(igdbId)) loadExtras(igdbId).catch(() => current && setExtras(null))
    return () => {
      current = false
      listeners.delete(update)
    }
  }, [igdbId])
  return extras
}
