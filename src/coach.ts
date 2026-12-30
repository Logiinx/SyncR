import { useSyncExternalStore } from 'react'
import { listen } from '@tauri-apps/api/event'
import { validIcons, type Icons } from './appIcons'
import { toLower, toRaise, type Named } from './gameAdvice'
import { readFile, settingsIn, type GameFile } from './gameFiles'
import { settingsFor, type GameSettings } from './gameSettings'
import { t } from './i18n'
import { read, write } from './localState'
import { askOpenApps, sameExe, withNewGameIcons } from './openApps'
import { onShortcutsChange, workingShortcutText } from './shortcuts'

// The performance overlay's coach (PC; user, 2026-12-26, mockup performance-coach.html): a box under
// the overlay's line that says what to change in a game's settings. Rust finds it out and shows it
// (performance_coach.rs, performance_coach_box.rs); here: its settings, its words and what it found
// in each game (its page: CoachSettings.tsx). Kept on this device: it depends on this PC's graphics card.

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

// How a game goes, sent while it's played (Report in performance_coach_box.rs)
export interface CoachReport {
  exe: string
  verdict: string | null // null: not known yet
  shown: number
  load: number
  held: string | null
  minutes: number // played this time
  found: boolean // this time
  closed: boolean
  told: boolean // it said that last time was different
  room: string | null // Room in performance_coach.rs, where the verdict is about it
}

const KEY = 'syncr.coach'
const GAMES_KEY = 'syncr.coachGames'
const DEFAULTS: CoachSettings = { on: true, least: 90, ideal: 160 }
const LONG_ENOUGH = 10 // minutes: a shorter session says nothing about the settings

// What the two numbers can be: 30 for a slow game, up to a fast screen's
export const LEAST = [30, 40, 50, 60, 75, 90, 100, 120, 144]
export const IDEAL = [40, 50, 60, 75, 90, 100, 120, 144, 160, 180, 200, 240, 360]

let settings: CoachSettings = { ...DEFAULTS, ...read<Partial<CoachSettings>>(KEY, {}) }
let games = validGames(read<unknown>(GAMES_KEY, []))
let tellRust = () => {}
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useCoach = () => useSyncExternalStore(subscribe, () => settings)
export const coachGames = () => games
export const useCoachGames = () => useSyncExternalStore(subscribe, () => games)

function validGames(value: unknown): CoachGame[] {
  if (!Array.isArray(value)) return []
  return value.filter((game) => typeof game?.exe === 'string').map((game) => ({ ...game, icons: validIcons(game.icons) }))
}

function saveGames(next: CoachGame[]) {
  games = next
  write(GAMES_KEY, games)
  listeners.forEach((listener) => listener())
  tellRust()
}

// "Ideally" stays above "At least"
export function saveCoach(change: Partial<CoachSettings>) {
  settings = { ...settings, ...change }
  if (settings.ideal <= settings.least) settings.ideal = IDEAL.find((ideal) => ideal > settings.least)!
  write(KEY, settings)
  // Said with the numbers of before
  if (change.least || change.ideal) games = games.map((game) => ({ ...game, last: undefined }))
  saveGames(games)
}

// What a game aims for. Changed, the coach starts afresh there: its box opens by itself again.
export function aimHighest(exe: string, highest: boolean) {
  saveGames(games.map((game) => (sameExe(game.exe, exe) ? { ...game, highest, quiet: false, found: false, last: undefined } : game)))
}

// A new game again, if it's played again
export function forgetGame(exe: string) {
  looks.delete(exe.toLowerCase())
  saveGames(games.filter((game) => !sameExe(game.exe, exe)))
}

// Two games with one name (their windows say the same): each with its file's name behind it
export function gameName(game: CoachGame, all: CoachGame[] = games) {
  const file = game.exe.replace(/\.exe$/i, '')
  const twice = all.some((other) => other.name === game.name && !sameExe(other.exe, game.exe))
  return !game.name ? file : twice ? `${game.name} (${file})` : game.name
}

// How a game shows in every list: the coach's name and icon for it (its window's title says more than
// its file), else the ones it was added with, else its file's name
export function gameLook(exe: string, coach: CoachGame[], added?: { name: string; icons: Icons }) {
  const known = coach.find((game) => sameExe(game.exe, exe))
  return { name: known?.name ? gameName(known, coach) : added?.name ?? gameName({ exe }), icons: { ...added?.icons, ...known?.icons } }
}

const goalOf = (game: CoachGame) => (game.highest ? 'highest' : `${settings.least}-${settings.ideal}`)

// Its result. None: not known yet, also after its goal has changed.
export const resultOf = (game: CoachGame) => (game.result?.goal === goalOf(game) ? game.result : undefined)

const aboutRoom = (verdict: string) => verdict === 'room' || verdict === 'overIdeal'
const hasRoom = (room?: string | null) => room === 'little' || room === 'lot'

// The list with this report in it, the game played last first
export function withReport(list: CoachGame[], { exe, verdict, shown, load, held, minutes, found, closed, told, room }: CoachReport): CoachGame[] {
  const before = list.find((game) => sameExe(game.exe, exe)) ?? { exe }
  // Room "so far", the busy parts not played enough: it says nothing yet, however long the session
  const long = verdict !== null && minutes >= LONG_ENOUGH && !(aboutRoom(verdict) && room === 'soFar')
  const fits = found || (long && aboutRoom(verdict) && room === 'calmOnly') // its busy parts need the settings as they are
  const [goal, sure] = [goalOf(before), found || long]
  const replaces = verdict !== null && held !== null && (sure || !before.result?.sure || before.result.goal !== goal)
  const game: CoachGame = {
    ...before,
    played: Date.now(),
    result: replaces ? { verdict, shown, load, held, room, goal, sure } : before.result,
    quiet: before.quiet || closed || found,
    found: found || (!!before.found && !told), // said once: not again until it's found again
    last: long && !fits ? { verdict, shown } : fits || told ? undefined : before.last,
  }
  return [game, ...list.filter((other) => !sameExe(other.exe, exe))]
}

// A title and a sentence each. Rust fills the {n} that is left: the frames per second last time.
function messages() {
  const { least, ideal } = settings
  const sure = t('Keep playing about a minute, to be sure.')
  return {
    measuring: [t('Measuring…'), t('Play a busy part for about 30 seconds.')],
    heavy: [t('Too heavy'), t('Lower the graphics a little: shadows first, then fog and effects.')],
    heavyFar: [t('Too heavy'), t('Lower the graphics a lot: shadows first, then fog and effects.')],
    processor: [t('Held back by the processor'), t('Lower graphics won’t help much. Try view distance, crowds or physics.')],
    processorRoom: [t('Held back by the processor'), `${t('Try lower view distance, crowds or physics.')} ${t('The graphics card has room: better lighting or reflections should cost little.')}`],
    ownLimit: [t('Held by your frame limit'), t('Raise it to {n} or more, or keep it if you chose it.', { n: least })],
    // The busy parts decide: not played enough yet, or they need the settings as they are
    roomSoFar: [t('Room so far'), t('Play a busy part, to be sure.')],
    roomCalmOnly: [t('Room in calm parts only'), t('Busy parts use the whole graphics card: keep these settings.')],
    overIdealCalmOnly: [t('Room in calm parts only'), t('Busy parts run slower: keep these settings, or set a frame limit around {n}.', { n: ideal })],
    room: [t('Room for better graphics'), t('Raise the quality a little: it should cost few frames.')],
    roomFar: [t('Room for better graphics'), t('Raise the quality a lot: it should cost few frames.')],
    roomLimit: [t('Room for better graphics'), t('Raise the quality a little: you should keep the same frames.')],
    roomLimitFar: [t('Room for better graphics'), t('Raise the quality a lot: you should keep the same frames.')],
    overIdeal: [t('Room for better graphics'), t('Raise the quality a little, or set a frame limit around {n}.', { n: ideal })],
    overIdealFar: [t('Room for better graphics'), t('Raise the quality a lot, or set a frame limit around {n}.', { n: ideal })],
    looksBalanced: [t('Looks balanced'), sure],
    balanced: [t('Balanced'), t('Keep these settings.')],
    faster: [t('Could be faster'), t('Lower the graphics step by step: shadows first, then fog and effects.')],
    fasterLimit: [t('Held by your frame limit'), t('Fine if you chose it. If not, remove it.')],
    looksTop: [t('Looks as fast as it gets'), sure],
    top: [t('As fast as it gets'), t('Lower graphics won’t give much more.')],
    noCard: [t('No coach on this PC'), t('Needs an NVIDIA card.')],
    stuttersNow: [t('It stutters'), t('Often calms down by itself: keep playing.')],
    stuttersStill: [t('Enough frames, but it stutters'), t('Try restarting the game, or a lower view distance or crowds.')],
    lastSlow: [t('Not balanced last time'), t('It was mostly too slow, around {n}.')],
    lastRoom: [t('Not balanced last time'), t('It had room for better graphics, around {n}.')],
    lastFaster: [t('Could be faster'), t('Last time, it stayed under its top, around {n}.')],
    lastStutters: [t('Not balanced last time'), t('It ran around {n}, but kept stuttering.')],
  }
}

// Too heavy by a lot, not a little: the number of performance_coach.rs (Aim::far)
export const FAR_UNDER = 0.8

// A result in words, as the box says it
export function resultWords(result: CoachResult): string[] | undefined {
  const { verdict, shown, held, room } = result
  const all: Record<string, string[] | undefined> = messages()
  if (verdict === 'stutters') return [t('Stutters'), all.stuttersStill![1]] // the box's title is too long for the list
  if (verdict === 'processor' && hasRoom(room)) return all.processorRoom
  if (aboutRoom(verdict) && room && !hasRoom(room)) return room === 'soFar' ? all.roomSoFar : all[`${verdict}CalmOnly`]
  const atLimit = `${verdict}Limit` // i18n-ok
  const key = held === 'fps' && all[atLimit] ? atLimit : verdict
  const lot = verdict === 'heavy' ? shown < settings.least * FAR_UNDER : room === 'lot'
  return (lot && all[`${key}Far`]) || all[key]
}

// Where its mark is on the scale, in %: too slow, balanced (from 36 to 64), room for better graphics
export function onScale({ verdict, shown, load, room }: CoachResult) {
  const { least, ideal } = settings
  const between = (from: number, to: number, part: number) => from + (to - from) * Math.min(1, Math.max(0, part))
  if (aboutRoom(verdict) && room && !hasRoom(room)) return room === 'calmOnly' ? 62 : 67 // nothing to change; not sure yet
  switch (verdict) {
    case 'balanced': case 'top': case 'stutters': return 50
    case 'faster': return 20 // how much more it could do isn't known
    case 'room': case 'overIdeal': return between(67, 96, Math.max((80 - load) / 40, (shown / ideal - 1) * 2)) // from 80 % on, the card is well used
    default: return between(4, 33, (shown / least - 0.5) * 2) // half of what it should be, or less: the far left
  }
}

function words() {
  const { least, ideal } = settings
  const keys = workingShortcutText('gameCoach')
  const withKeys = (text: string) => (keys ? text.replace('{keys}', keys) : '')
  const said = messages()
  const done = ([title, text]: string[]) => [`${title} ✓`, text]
  return {
    messages: { ...said, balanced: done(said.balanced), top: done(said.top) },
    least: t('At least {n}', { n: least }),
    between: t('{least} to {ideal}', { least, ideal }),
    highest: t('Highest FPS'),
    newGame: t('New game'),
    closes: t('Closes by itself'),
    done: withKeys(t('{keys}: done')),
    close: withKeys(t('{keys}: close')),
    again: withKeys(t('{keys}: tune it again')),
  }
}

// The games played since SyncR started that have settings to choose (gameSettings.ts), by their file in lower case,
// with their own settings file when SyncR can read it (gameFiles.ts)
const played = new Map<string, { settings: GameSettings; file: GameFile | null }>()

// With each report, about once a minute: a game's name may come later than its file, and its settings may have changed
// (many games only save them when you quit)
async function readSettings(exe: string) {
  const known = played.get(exe.toLowerCase())
  const settings = known?.settings ?? (await settingsFor(exe, games.find((game) => sameExe(game.exe, exe))?.name))
  if (!settings) return
  const file = (await readFile(settings.id)) ?? known?.file ?? null // being written: as it was
  if (known && file?.text === known.file?.text) return
  played.set(exe.toLowerCase(), { settings, file })
  tellRust()
}

// What the box says in such a game, in place of "shadows first…" (mockup coach-box-now.html): which of your settings to
// change, or to what "at most" when SyncR can't read them, as yours may be lower already. All of them, and where they
// come from: GameSettingsWindow.tsx.
function advice() {
  const all = messages()
  return [...played].flatMap(([exe, { settings: game, file }]) => {
    if (game.like && !file) return [] // another game's settings: too unsure for "at most"
    const now = file ? settingsIn(game.id, file).used : undefined
    const inGame = game.like ? t('As in Elden Ring:') : t('In this game:')
    const lower = (text: string, lot: boolean): Said => {
      const named = toLower(game, lot, now)
      const none = game.like ? t('Your settings are already as low as recommended for Elden Ring.') : t('Your settings are already as low as recommended.')
      if (!named.length) return [`${none} ${t('Try a lower resolution, or DLSS if the game has it.')}`, []]
      return [`${text} ${named.every(([, mine]) => mine) ? inGame : t('In this game, at most:')}`, named]
    }
    const higher = now ? toRaise(game, now) : []
    const free = now ? toRaise(game, now, true) : []
    const raise = (text: string, named: Named[]): Said => [`${text} ${inGame}`, named]
    const [few, little, lot] = [higher.slice(0, LITTLE), t('Raise the quality a little.'), t('Raise the quality a lot.')]
    return [{
      exe,
      says: {
        heavy: lower(t('Lower the graphics a little.'), false),
        heavyFar: lower(t('Lower the graphics a lot.'), true),
        faster: lower(t('Lower the graphics step by step.'), true),
        // Nothing to raise: the usual sentence
        ...(higher.length && {
          room: raise(little, few), roomFar: raise(lot, higher), roomLimit: raise(little, few), roomLimitFar: raise(lot, higher),
          overIdeal: raise(all.overIdeal[1], few), overIdealFar: raise(all.overIdealFar[1], higher),
        }),
        ...(free.length && { processorRoom: raise(`${t('Try lower view distance, crowds or physics.')} ${t('The graphics card has room: raising this should cost few frames.')}`, free.slice(0, LITTLE)) }),
      },
    }]
  })
}
type Said = [text: string, rows: Named[]]
const LITTLE = 2 // settings to raise, when there's a little room

// For performance_coach_box.rs, with the overlay's own settings (performanceOverlay.ts)
export function coachConfig() {
  return {
    ...settings,
    games: games.map(({ exe, highest, quiet, found, last }) => ({ exe, highest: !!highest, quiet: !!quiet, last: (found && last) || null })),
    advice: advice(),
    words: words(),
  }
}

// Its name and icon, taken while it runs: its window's title first, as a game's file often has a code
// name or none ("PathOfExileSteam"). Looked at a few times each time SyncR runs: its window may have no
// title yet, or a title with live numbers in it. No more, as each look reads every open app's file.
const LOOKS = 5
const looks = new Map<string, number>() // by its file, in lower case

async function nameGame(exe: string) {
  const looked = looks.get(exe.toLowerCase()) ?? 0
  if (looked >= LOOKS) return
  looks.set(exe.toLowerCase(), looked + 1)
  const { apps } = await askOpenApps()
  const app = apps.find((app) => sameExe(app.exe, exe))
  const game = games.find((game) => sameExe(game.exe, exe))
  if (!app || !game) return
  // No title yet: its program's own name only if none comes, as it would stay
  const name = game.name || app.title.trim() || looked + 1 === LOOKS ? nameFrom(game.name, app) : undefined
  const icons = Object.keys(game.icons ?? {}).length ? game.icons : app.icons
  if (name !== game.name || icons !== game.icons) saveGames(games.map((other) => (other === game ? { ...game, name, icons } : other)))
}

// What its title says now against the name kept so far: only the start they share stays, "Americas | larp"
// of "Americas | larp 35 fps 28.6 ms/frame", when it ends at a sign ("Game - Menu") or a live number.
// Else ("Call of Duty: …" and "Call of Duty HQ"), or when they share nothing ("Loading"), it's another
// window: the name stays; or a title that starts with a live number: its program's own name.
export function nameFrom(kept: string | undefined, { title, name }: { title: string; name: string }) {
  const now = title.trim()
  if (!kept) return now || name
  if (!now) return kept
  const [before, words] = [kept.split(/\s+/), now.split(/\s+/)]
  const changed = before.findIndex((word, index) => word !== words[index])
  if (changed < 0) return kept
  if (changed === 0) return /\d/.test(before[0]) && /\d/.test(words[0]) ? name : kept
  const [shared, was, is] = [before.slice(0, changed).join(' '), before[changed], words[changed]]
  const atSign = /[|:·•,;([{–—-]$/.test(shared) || /^[|:·•,;([{–—-]/.test(was) || /^[|:·•,;([{–—-]/.test(is)
  if (is && !atSign && !(/\d/.test(was) && /\d/.test(is))) return kept
  return shared.replace(/[\s|:·•,;([{–—-]+$/, '') || kept
}

// The icon sizes the list misses (SyncR's scale or a screen changed), for the games running now
export async function readGameIcons() {
  if (!games.length) return
  const open = await askOpenApps()
  const filled = withNewGameIcons(games, open)
  if (filled) saveGames(filled)
}

// Main window only. changed: something Rust has to know.
export function startCoach(changed: () => void) {
  tellRust = changed
  // A game starts: its settings are ready before the box needs them
  void listen<string>('coach-playing', ({ payload }) => void readSettings(payload).catch(console.error))
  void listen<CoachReport>('coach-game', ({ payload }) => {
    saveGames(withReport(games, payload))
    nameGame(payload.exe).then(() => readSettings(payload.exe)).catch(console.error)
  })
  onShortcutsChange(changed)
}
