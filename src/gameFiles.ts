import data from './gameFiles.json'
import { aboutFor, tipsFor, type AboutSettings, type GameSetting, type GameSettings, type GameTip } from './gameSettings'
import { invoke } from './invoke'
import { isPcApp } from './platform'

// What a game is set to now, and changing it (PC; user, 2026-12-30, mockup .claude/mockups/game-settings-now.html), in its
// own settings file. Rust finds the file by the game's id, backs it up and writes it (game_files.rs); gameFiles.json says
// which of its lines is which setting of the list (gameSettingsList.json), and its values in the words of the game's menu.
// Only what's sure is there: a setting left out shows "–". Each one was checked on real files.

type Level = string | number | boolean | number[]
type Words = Record<string, string> // the file's word: the menu's, from the lowest to the highest
interface GameKnown {
  words: Words
  keys: Record<string, string | [key: string, words: Words]> // by the setting's name in the list
  custom: Record<string, string> // the game's preset, by the file's words: on another one, the game may not use the settings one by one. Not put back.
  along?: Record<string, Record<string, string>> // a setting the game only uses when another one is on "Custom"
  with?: Record<string, Record<string, Level[]>> // the lines the game changes with one of its own, by that one's number
  onlyShown?: string[] // SyncR doesn't change these
  menuOnly?: true // nor any of them: the game puts its own back at its start
}

// Notes on gameFiles.json:
// - Cyberpunk 2077, Screen Space Reflections: "Insane" in the file is "Psycho" in the menu, both the one over Ultra
// - Red Dead Redemption 2: its sliders ("3–4 steps") are left out, as the file has only a number. Soft Shadows'
//   lowest one is "Off" in the menu, and what the file says then isn't known. DLSS: a second line goes with it
//   (dlssQuality), and which number goes with which isn't known. "locked": its advanced settings.
// - Clair Obscur: Expedition 33 and Hogwarts Legacy have the same settings in a save too (a .sav), which wins
// - Hogwarts Legacy: its file calls the material "shading" and the fog "volumetrics"
// - Kingdom Come: Deliverance II: from 1 (Low) to 5 (Experimental)
// - Path of Exile 2: checked against its menu. Sun Shadow Quality is "screenspace_effects_resolution", the only
//   list of the menu left once the others are matched. On for its dynamic resolution and culling is the lighter one.
// - Helldivers 2: from the post "Interesting analysis of user_settings.config file" on Steam and a picture of its
//   menu. Space Quality: what 1 is called isn't known.
// - Phantom Blade Zero: what the numbers of its ray tracing are isn't known
const known = data as unknown as Record<string, GameKnown>
// Nightreign's file has the same lines as Elden Ring's, but for ray tracing
export const FILES: Record<string, GameKnown> = { ...known, nightreign: known.eldenring }

const isJson = (text: string) => text.trimStart().startsWith('{')
const isXml = (text: string) => text.trimStart().startsWith('<')

// Every name and value in a file. A name that's there twice with two values isn't kept: which one counts isn't known.
export function valuesOf(text: string) {
  const values = new Map<string, string | null>()
  const add = (name: string, value: string) => values.set(name, values.has(name) && values.get(name) !== value ? null : value)
  if (isJson(text)) {
    // Cyberpunk 2077: groups of { name, value }
    const look = (part: unknown) => {
      if (!part || typeof part !== 'object') return
      const { name, value } = part as { name?: unknown; value?: unknown }
      if (typeof name === 'string' && ['string', 'number', 'boolean'].includes(typeof value)) add(name, String(value))
      Object.values(part).forEach(look)
    }
    look(JSON.parse(text))
  } else if (!isXml(text)) {
    // name=value or name = value, one a line. Helldivers 2: [ … ] over several lines.
    for (const [, name, value] of text.matchAll(/^[ \t]*([\w.]+)[ \t]*=[ \t]*(\[\r?\n[^\]]*\]|[^\r\n]*)/gm)) add(name, value.trim())
  } else {
    // Kingdom Come: <Attr name="…" value="…" />
    for (const [, name, value] of text.matchAll(/<Attr name="([\w.-]+)" value="([^"]*)"/g)) add(name, value)
    // <Name>value</Name> or <name value="…" />
    for (const [, name, quoted, inside] of text.matchAll(/<([\w-]+)(?:\s+value="([^"]*)"\s*\/>|>([^<>]*)<\/\1>)/g)) add(name, quoted ?? inside.trim())
  }
  return values
}

// The same text with some values changed, all the rest to the letter
export function withValues(text: string, wanted: Record<string, string>) {
  let changed = text
  for (const [key, value] of Object.entries(wanted)) {
    changed = isJson(text)
      ? changed.replace(new RegExp(`"name"\\s*:\\s*"${key}"[^{}]*`, 'g'), (option) => withOption(option, value))
      : isXml(text)
        ? changed.replace(new RegExp(`(<(?:Attr name="${key}" value="|${key}(?:\\s+value="|>)))[^"<]*`, 'g'), (_, start: string) => start + value)
        : changed.replace(new RegExp(`^([ \\t]*${key.replaceAll('.', '\\.')}[ \\t]*=[ \\t]*)(?:\\[\\r?\\n[^\\]]*\\]|[^\\r\\n]*)`, 'gm'), (_, start: string) => start + value)
  }
  const [before, after] = [valuesOf(text), valuesOf(changed)]
  for (const key of new Set([...before.keys(), ...after.keys(), ...Object.keys(wanted)])) {
    if (after.get(key) !== (Object.hasOwn(wanted, key) ? wanted[key] : before.get(key))) throw new Error(`A game's settings file can't be changed safely: ${key}`) // i18n-ok
  }
  return changed
}

// Cyberpunk 2077's have their value and, when it's one of a list, its place in it
function withOption(option: string, value: string) {
  const list = option.match(/"values"\s*:\s*(\[[^\]]*\])/)
  // The preset's list isn't in the file: "Custom" is its first
  const place = list ? (JSON.parse(list[1]) as unknown[]).findIndex((one) => String(one) === value) : 0
  if (place < 0) throw new Error('Not one of the values the game has for this setting') // i18n-ok
  return option
    .replace(/("value"\s*:\s*)("[^"]*"|[\w.+-]+)/, (_, start: string, old: string) => start + (old.startsWith('"') ? JSON.stringify(value) : value))
    .replace(/("index"\s*:\s*)-?\d+/, (_, start: string) => start + place)
}

const wordsOf = (id: string, name: string) => {
  const file = FILES[id]
  const key = file?.keys[name]
  return key === undefined ? undefined : typeof key === 'string' ? { key, words: file.words } : { key: key[0], words: key[1] }
}

export type Current = Record<string, string> // what each setting is set to, by its name. Not in it: not known.

function inWords(id: string, valueOf: (key: string) => string | null | undefined): Current {
  const now: Current = {}
  for (const name of Object.keys(FILES[id]?.keys ?? {})) {
    const { key, words } = wordsOf(id, name)!
    const value = valueOf(key)
    if (value && Object.hasOwn(words, value)) now[name] = words[value]
  }
  return now
}

export interface GameFile {
  text: string
  open: boolean // the game is running: nothing can be changed, it writes its own over it
  saved: number | null // when the last backup was made
  changes: Record<string, { before: string; set: string }> // what SyncR changed, by the file's own names and words
}

// The changes still there. Another value in the file: you changed it in the game since, so that one is yours. All of
// them, once you picked one of the game's presets.
function stillThere(id: string, { text, changes }: GameFile): GameFile['changes'] {
  const values = valuesOf(text)
  if (Object.entries(FILES[id].custom).some(([key, custom]) => (values.get(key) ?? custom) !== custom)) return {}
  const there = Object.fromEntries(Object.entries(changes).filter(([key, { before, set }]) => before !== set && values.get(key) === set))
  // The lines that go with one changed in the game since are the game's too
  for (const [key, others] of Object.entries(FILES[id].with ?? {})) if (!there[key]) for (const other of Object.keys(others)) delete there[other]
  return there
}

// used: what the file says. current: yours, from before SyncR changed it.
export function settingsIn(id: string, file: GameFile) {
  const [values, changed] = [valuesOf(file.text), stillThere(id, file)]
  return { used: inWords(id, (key) => values.get(key)), current: inWords(id, (key) => changed[key]?.before ?? values.get(key)) }
}

const wordIn = (words: Words, wanted: string) => Object.entries(words).find(([, word]) => word === withoutSide(wanted))?.[0]
export const withoutSide = (text: string) => text.replace(/ or (above|lower)$/i, '') // "High or above" is set to High

// One of its values, by the game's own menu. canSet: SyncR can change it to that one too.
export const isKnown = (id: string, name: string, to: string) => !FILES[id]?.onlyShown?.includes(name) && wordIn(wordsOf(id, name)?.words ?? {}, to) !== undefined
export const canSet = (id: string, name: string, to: string) => !FILES[id]?.menuOnly && isKnown(id, name, to)
export const isSetTo = (now: string | undefined, to: string) => now === withoutSide(to)

// As Helldivers 2 writes them
const lineOf = (level: Level) => (Array.isArray(level) ? `[\n${level.map((one) => `\t\t${one}\n`).join('')}\t]` : String(level))

// The file with some settings changed. null: back to yours.
export function changed(id: string, file: GameFile, wanted: Record<string, string | null>) {
  const { custom, along = {}, menuOnly } = FILES[id]
  if (menuOnly) wanted = {}
  const [values, before] = [valuesOf(file.text), stillThere(id, file)]
  const changes = { ...before }
  const words: Record<string, string> = {}
  const yoursOf = (key: string) => before[key]?.before ?? values.get(key)
  const put = (key: string, yours: string, set: string) => {
    words[key] = set
    delete changes[key]
    if (set !== yours) changes[key] = { before: yours, set }
  }
  const others = Object.keys(wanted).map((name) => wanted[name] !== null && along[name])
  // The other way round: a group no longer on Custom, so the game ignores its parts: back to yours
  const wordAfter = (name: string) => wanted[name] ?? wordsOf(id, name)!.words[yoursOf(wordsOf(id, name)!.key) ?? '']
  const ignored = Object.keys(along).filter((part) => before[wordsOf(id, part)!.key] && Object.entries(along[part]).some(([group, needed]) => group in wanted && wordAfter(group) !== needed))
  const back = Object.fromEntries(ignored.map((part) => [part, null]))
  for (const [name, to] of Object.entries({ ...back, ...Object.assign({}, ...others), ...wanted } as typeof wanted)) {
    const setting = wordsOf(id, name)
    const yours = setting && yoursOf(setting.key)
    const set = to === null ? yours : setting && wordIn(setting.words, to)
    if (!setting || !yours || !set) continue
    put(setting.key, yours, set)
    for (const [key, levels] of Object.entries(FILES[id].with?.[setting.key] ?? {})) {
      const mine = yoursOf(key)
      if (mine) put(key, mine, set === yours ? mine : lineOf(levels[Number(set)]))
    }
  }
  if (Object.keys(changes).length) for (const key of Object.keys(custom)) if (values.has(key)) words[key] = custom[key]
  // fresh: nothing of SyncR's is in the file now, so it's worth a new backup
  return { text: withValues(file.text, words), changes, fresh: !Object.keys(before).length }
}

// null: a game whose file isn't known or isn't on this PC, or nothing in it that is known
export async function readFile(id: string): Promise<GameFile | null> {
  if (!isPcApp() || !FILES[id]) return null
  try {
    return usable(id, await invoke<GameFile | null>('game_settings_read', { id }))
  } catch (error) {
    console.warn('What a game is set to now:', error)
    return null
  }
}

const usable = (id: string, file: GameFile | null) => (file && Object.keys(settingsIn(id, file).used).length ? file : null)

export type Refused = 'open' | 'changed' | 'readonly'

// The file after it, and why it wasn't changed, if so
export async function setInFile(id: string, file: GameFile, wanted: Record<string, string | null>) {
  const write = async (now: GameFile) => {
    const next = changed(id, now, wanted)
    if (next.text === now.text) return { file: now, refused: null } // a click on the one in use
    const answer = await invoke<{ file: GameFile | null; refused: Refused | null }>('game_settings_write', { id, was: now.text, ...next })
    return { file: usable(id, answer.file), refused: answer.refused }
  }
  const answer = await write(file)
  // Changed since it was read (the game just closed): once more, on what's there now
  return answer.refused === 'changed' && answer.file ? write(answer.file) : answer
}

// All a game's window needs, before it opens: its columns never change under your eyes
export interface GameDetails {
  settings: GameSettings
  tips: GameTip[]
  about: AboutSettings
  file: GameFile | null
}
export async function detailsOf(settings: GameSettings): Promise<GameDetails> {
  const [tips, about, file] = await Promise.all([tipsFor(settings), aboutFor(settings), readFile(settings.id)])
  return { settings, tips, about, file }
}

// A setting's values, from the lowest, as in gameFiles.json. By number when they all are: JavaScript puts the whole
// ones first ("0", "1", "0.25").
export function levelsOf(id: string, name: string) {
  const levels = Object.entries(wordsOf(id, name)?.words ?? {})
  if (levels.every(([value]) => value && !isNaN(Number(value)))) levels.sort(([a], [b]) => Number(a) - Number(b))
  return levels.map(([, word]) => word)
}

// Where a value stands among them: 0 = the lowest
const levelOf = (id: string, name: string, word: string) => levelsOf(id, name).indexOf(word)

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

// The recommended one to set, here or in the game's menu: the tested one, else the first
export function bestOf(id: string, { name, to }: GameSetting) {
  const can = to.filter(({ text }) => isKnown(id, name, text))
  return (can.find(({ tested }) => tested) ?? can[0])?.text
}

// Values that don't go from "less work" to "more work" for the graphics card
const NO_ORDER = /DLSS|API|Renderer/

// How many steps lower (-1, -2…) or higher (1, 2…) than what it's set to; 0: can't be said
export function stepTo(id: string, name: string, now: string, to: string) {
  const [from, next] = [levelOf(id, name, now), levelOf(id, name, withoutSide(to))]
  return NO_ORDER.test(name) || from < 0 || next < 0 || [now, to].includes('Custom') ? 0 : next - from
}
