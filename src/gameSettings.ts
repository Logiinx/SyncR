import { fold, searchWords } from './foldText'
import { currentLanguage, frenchSpaces } from './i18n'

// What to choose in a game's graphics settings (PC; user, 2026-12-29), for the games savemyframes.com
// covers. The list is a file of SyncR's (gameSettingsList.json, made by .claude/savemyframes/make-list.mjs):
// nothing is asked from the site. Setting names and values stay in English, as on the site.

export type GameNote = 'taste' | 'broken' | 'memory' | 'memory8' | 'memory8medium' | 'memory8at1440' | 'memory8highWithRay' | 'memory8noRay' | 'memory12withRay'

// Frames per second on the site's test PC
export interface SettingsFps {
  from?: number // with the highest settings, and the gain in %. None: nothing it can be compared with.
  gain?: number
  to: number
  orMore?: boolean
  about?: 'estimated' | 'separate' | 'shared' | 'moment' | 'older' // not simply measured: two separate tests, one test for both profiles, a single moment, an older version of the game
  card: string
  processor?: string
  memory?: string
  size?: string // the resolution and DLSS
  by?: string
}

export interface GameSetup {
  profile: 'optimized' | 'quality' | 'performance' | 'competitive'
  ray: 'off' | 'on' | 'pt' // pt: path tracing
  fps: SettingsFps | null // null: not tested
}

// Each one once, or one per setup when they differ
type PerSetup<T> = T | T[]
type Row = [name: string, from: PerSetup<string>, to: PerSetup<string>, note?: PerSetup<GameNote | ''>, ray?: 1]

export interface GameSettings {
  id: string
  name: string
  files: string[] // the program it runs as, in lower case. Not one that another game has too ("PathOfExile.exe").
  page: string // on savemyframes.com
  base: string // the highest settings' name, "Ultra+"
  setups: GameSetup[]
  rows: Row[] // in the order of the game's menu
  like?: string // the id of the game whose settings these are: the site doesn't have this one
}

export interface GameSetting {
  name: string
  from: string // with the highest settings. Empty: not known.
  to: { text: string; tested: boolean }[] // one is enough; tested: the one the frames per second were measured with. Empty: your choice.
  note?: GameNote
}

// Nightreign isn't on the site: Elden Ring's settings, said to be so (user, 2026-12-30). Both have nearly the
// same ones (their files compared), but for ray tracing. No frames per second: not tested in it.
export function withNightreign(list: GameSettings[]): GameSettings[] {
  const { id: like, page, base, setups, rows } = list.find(({ id }) => id === 'eldenring')!
  // i18n-ok
  return [...list, { id: 'nightreign', name: 'Elden Ring Nightreign', files: ['nightreign.exe'], page, base, like, setups: setups.map((setup) => ({ ...setup, fps: null })), rows: rows.filter(([name]) => name !== 'Ray Tracing Quality') }]
}

export const loadList = () => import('./gameSettingsList.json').then(({ default: list }) => withNightreign(list as unknown as GameSettings[]))
export const KNOWN_GAMES = 48 // how many it has, said before it's loaded (a test checks)

// Letters and digits only: "SILENT HILL 2  " and "Silent Hill 2" are the same
const plain = (name: string) => fold(name).folded.replace(/[^\p{L}\p{N}]+/gu, '')

// By its program's file, else by its exact name: a game of the same series never gets another one's settings.
export function findGame(list: GameSettings[], exe: string, name = '') {
  const [file, called] = [exe.toLowerCase(), plain(name)]
  return list.find((game) => game.files.includes(file)) ?? list.find((game) => !!called && plain(game.name) === called)
}

// What's typed in the window of all the games: "spiderman", "assassins creed", or the short name ("rdr2")
export function matchingGames(list: GameSettings[], query: string) {
  const words = searchWords(query).map(plain)
  return list.filter(({ id, name }) => words.every((word) => plain(name).includes(word) || id.startsWith(word)))
}

export const settingsFor = async (exe: string, name?: string) => findGame(await loadList(), exe, name)

// The site's tips, rewritten short in our own words, in English and French (gameSettingsTips.json: not
// in src/fr/, so they're only loaded with the window). About a setting of the list: its name. Else a
// title, for the top of the list.
export type GameTip = [about: string | [en: string, fr: string], en: string, fr: string]
export async function tipsFor({ id, like }: GameSettings) {
  const { default: tips } = await import('./gameSettingsTips.json')
  const all = (tips as unknown as Record<string, GameTip[]>)[like ?? id] ?? []
  return like ? all.filter(([about]) => typeof about === 'string') : all // the others are about the test, or that game's own limits
}

// What each setting does (user, 2026-12-30: an ⓘ after its name), in our own words: the same names mean the same in
// all the games ("all"), but for a game's own ones, under its id.
export type GameAbout = [names: string[], en: string, fr: string]
export type AboutSettings = Map<string, GameAbout>
export async function aboutFor({ id, like }: GameSettings): Promise<AboutSettings> {
  const { default: file } = await import('./gameSettingsAbout.json')
  const about = file as unknown as Record<string, GameAbout[] | undefined>
  return new Map([...about.all!, ...(about[like ?? id] ?? [])].flatMap((one) => one[0].map((name) => [name, one])))
}

const said = (en: string, fr: string) => (currentLanguage() === 'fr' ? frenchSpaces(fr) : en)
export const tipText = ([, en, fr]: GameTip | GameAbout) => said(en, fr)
export const tipTitle = ([about]: GameTip) => (typeof about === 'string' ? undefined : said(...about))

// Every setting of a setup. The ray tracing ones only when it's on.
export function settingsOf({ setups, rows }: GameSettings, setup: number): GameSetting[] {
  const here = <T>(value: PerSetup<T>) => (Array.isArray(value) ? value[setup] : value)
  const off = setups[setup].ray === 'off'
  return rows.filter(([, , , , ray]) => !(ray && off)).map(([name, from, to, note]) => ({ name, from: here(from), to: choices(here(to)), note: (note && here(note)) || undefined }))
}

// Something to change from the highest settings (also when those aren't known), not to leave as it is
export const isChange = ({ from, to }: GameSetting) => to.length > 0 && !(to.length === 1 && to[0].text === from)

// What a game's setups let you pick, in the list's order: every profile exists with every ray tracing mode
export const profilesOf = ({ setups }: GameSettings) => ({ profiles: [...new Set(setups.map(({ profile }) => profile))], rays: [...new Set(setups.map(({ ray }) => ray))] })
export const setupFor = ({ setups }: GameSettings, profile: GameSetup['profile'], ray: GameSetup['ray']) => setups.findIndex((setup) => setup.profile === profile && setup.ray === ray)

// "Medium* or High": the star is the tested one. "High or above" is one choice.
function choices(value: string) {
  if (!value) return []
  const all = value.split(/ or (?!above|lower)/i)
  return all.map((text) => ({ text: text.replace('*', ''), tested: all.length === 1 || text.endsWith('*') }))
}
