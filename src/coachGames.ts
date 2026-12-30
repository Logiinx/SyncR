import { validIcons, type Icons } from './appIcons'
import { read } from './localState'
import { sameExe } from './openApps'

// What the overlay's coach keeps on this device: its settings and the games it knows (coach.ts changes
// them). Apart from it: the overlay's menu (overlayMenu.tsx) reads them without loading the notes' database.

export interface CoachSettings {
  on: boolean
  least: number // frames per second: under it, too slow
  ideal: number // over it, better graphics are worth it
}

// How a game ran, on average while `verdict` was its result
export interface CoachResult {
  verdict: string // Verdict in performance_coach.rs
  shown: number // frames per second
  load: number // the graphics card's, in %
  held: string // what held them back: gpu, cpu or fps (a limit)
  room?: string | null // how much better its graphics could be: Room in performance_coach.rs. None: kept before 2026-12-30.
  goal: string // what the game aimed for then (goalOf)
  sure: boolean // found, or a long enough session: a short one no longer replaces it
}

export interface CoachGame {
  exe: string // the program's file name
  name?: string // both from its window, while it's played (nameGame)
  icons?: Icons
  played?: number // when, the last time
  result?: CoachResult
  highest?: boolean // it aims for as many frames per second as possible, whatever the two numbers
  quiet?: boolean // found or closed once: the box no longer opens by itself
  found?: boolean // its balance was found, and no session has said otherwise since
  last?: { verdict: string; shown: number } // the last session, when it was long enough and never balanced
}

export const SETTINGS_KEY = 'syncr.coach'
export const GAMES_KEY = 'syncr.coachGames'
const DEFAULTS: CoachSettings = { on: true, least: 90, ideal: 160 }

export const storedCoach = (): CoachSettings => ({ ...DEFAULTS, ...read<Partial<CoachSettings>>(SETTINGS_KEY, {}) })
export const storedGames = () => validGames(read<unknown>(GAMES_KEY, []))

function validGames(value: unknown): CoachGame[] {
  if (!Array.isArray(value)) return []
  return value.filter((game) => typeof game?.exe === 'string').map((game) => ({ ...game, icons: validIcons(game.icons) }))
}

// Two games with one name (their windows say the same): each with its file's name behind it
export function nameAmong(game: CoachGame, all: CoachGame[]) {
  const file = game.exe.replace(/\.exe$/i, '')
  const twice = all.some((other) => other.name === game.name && !sameExe(other.exe, game.exe))
  return !game.name ? file : twice ? `${game.name} (${file})` : game.name
}

// How a game shows in every list: the coach's name and icon for it (its window's title says more than
// its file), else the ones it was added with, else its file's name
export function gameLook(exe: string, coach: CoachGame[], added?: { name: string; icons: Icons }) {
  const known = coach.find((game) => sameExe(game.exe, exe))
  return { name: known?.name ? nameAmong(known, coach) : added?.name ?? nameAmong({ exe }, []), icons: { ...added?.icons, ...known?.icons } }
}
