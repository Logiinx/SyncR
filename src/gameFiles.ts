import data from './gameFiles.json'
import { tipsFor, type GameSetting, type GameSettings, type GameTip } from './gameSettings'
import { invoke } from './invoke'
import { isPcApp } from './platform'

// What a game is set to now (PC; user, 2026-12-30, mockup .claude/mockups/game-settings-now.html), read from its
// own settings file. Rust finds the file by the game's id (game_files.rs); gameFiles.json says
// which of its lines is which setting of the list (gameSettingsList.json), and its values in the words of the game's menu.
// Only what's sure is there: a setting left out shows "–". Each one was checked on real files.

type Words = Record<string, string> // the file's word: the menu's, from the lowest to the highest
interface GameFile {
  words: Words
  keys: Record<string, string | [key: string, words: Words]> // by the setting's name in the list
}

// Notes on gameFiles.json:
// - Cyberpunk 2077, Screen Space Reflections: "Insane" in the file is "Psycho" in the menu, both the one over Ultra
// - Red Dead Redemption 2: its sliders ("3–4 steps") are left out, as the file has only a number. Soft Shadows'
//   lowest one is "Off" in the menu, and what the file says then isn't known.
const known = data as unknown as Record<string, GameFile>
// Nightreign's file has the same lines as Elden Ring's, but for ray tracing
export const FILES: Record<string, GameFile> = { ...known, nightreign: known.eldenring }

// Every name and value in a file. A name that's there twice with two values isn't kept: which one counts isn't known.
export function valuesOf(text: string) {
  const values = new Map<string, string | null>()
  const add = (name: string, value: string) => values.set(name, values.has(name) && values.get(name) !== value ? null : value)
  if (text.trimStart().startsWith('{')) {
    // Cyberpunk 2077: groups of { name, value }
    const look = (part: unknown) => {
      if (!part || typeof part !== 'object') return
      const { name, value } = part as { name?: unknown; value?: unknown }
      if (typeof name === 'string' && ['string', 'number', 'boolean'].includes(typeof value)) add(name, String(value))
      Object.values(part).forEach(look)
    }
    look(JSON.parse(text))
  } else {
    // <Name>value</Name> or <name value="…" />
    for (const [, name, quoted, inside] of text.matchAll(/<([\w-]+)(?:\s+value="([^"]*)"\s*\/>|>([^<>]*)<\/\1>)/g)) add(name, quoted ?? inside.trim())
  }
  return values
}

const wordsOf = (id: string, name: string) => {
  const file = FILES[id]
  const key = file?.keys[name]
  return key === undefined ? undefined : typeof key === 'string' ? { key, words: file.words } : { key: key[0], words: key[1] }
}

export type Current = Record<string, string> // what each setting is set to, by its name. Not in it: not known.

export function currentOf(id: string, text: string): Current {
  const values = valuesOf(text)
  const now: Current = {}
  for (const name of Object.keys(FILES[id]?.keys ?? {})) {
    const { key, words } = wordsOf(id, name)!
    const value = values.get(key)
    if (value && Object.hasOwn(words, value)) now[name] = words[value]
  }
  return now
}

// null: a game whose file isn't known or isn't on this PC, or nothing in it that is known
export async function readCurrent(id: string) {
  if (!isPcApp() || !FILES[id]) return null
  try {
    const text = await invoke<string | null>('game_settings_text', { id })
    const now = text ? currentOf(id, text) : {}
    return Object.keys(now).length ? now : null
  } catch (error) {
    console.warn('What a game is set to now:', error)
    return null
  }
}

// All a game's window needs, before it opens: its columns never change under your eyes
export interface GameDetails {
  settings: GameSettings
  tips: GameTip[]
  now: Current | null
}
export async function detailsOf(settings: GameSettings): Promise<GameDetails> {
  const [tips, now] = await Promise.all([tipsFor(settings), readCurrent(settings.id)])
  return { settings, tips, now }
}

// Where a value stands among a setting's: 0 = the lowest
const levelOf = (id: string, name: string, word: string) => Object.values(wordsOf(id, name)?.words ?? {}).indexOf(word)

// Known, and none of the recommended ones. "High or above": from High up. A setting that's your choice never differs.
export const differs = (id: string, setting: GameSetting, now: string | undefined) => now !== undefined && setting.to.length > 0 && !isRecommended(id, setting, now)

function isRecommended(id: string, { name, to }: GameSetting, now: string) {
  return to.some(({ text }) => {
    const [, from, side] = text.match(/^(.*) or (above|lower)$/i) ?? []
    if (!side) return text === now
    const [mine, theirs] = [levelOf(id, name, now), levelOf(id, name, from)]
    return theirs >= 0 && (side.toLowerCase() === 'above' ? mine >= theirs : mine <= theirs)
  })
}

// Values that don't go from "less work" to "more work" for the graphics card
const NO_ORDER = /DLSS|API/

// Lower (-1) or higher (1) than what it's set to; 0: can't be said
export function stepTo(id: string, name: string, now: string, to: string) {
  const [from, next] = [levelOf(id, name, now), levelOf(id, name, to.replace(/ or (above|lower)$/i, ''))]
  return NO_ORDER.test(name) || from < 0 || next < 0 || [now, to].includes('Custom') ? 0 : Math.sign(next - from)
}
