import { listen } from '@tauri-apps/api/event'
import { t } from './i18n'
import { read, write } from './localState'
import { onShortcutsChange, workingShortcutText } from './shortcuts'

// The performance overlay's coach (PC; user, 2026-12-26, mockup performance-coach.html): a box under
// the overlay's line that says what to change in a game's settings. Rust finds it out and shows it
// (performance_coach.rs, performance_coach_box.rs); here: its settings, its words and what it found
// in each game. Kept on this device: it depends on this PC's graphics card.

export interface CoachSettings {
  on: boolean
  least: number // frames per second: under it, too slow
  ideal: number // over it, better graphics are worth it
}

export interface CoachGame {
  exe: string // the program's file name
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
  minutes: number // played this time
  found: boolean // this time
  closed: boolean
  told: boolean // it said that last time was different
}

const KEY = 'syncr.coach'
const GAMES_KEY = 'syncr.coachGames'
const DEFAULTS: CoachSettings = { on: true, least: 90, ideal: 160 }
const LONG_ENOUGH = 10 // minutes: a shorter session says nothing about the settings

const settings: CoachSettings = { ...DEFAULTS, ...read<Partial<CoachSettings>>(KEY, {}) }
let games = validGames(read<unknown>(GAMES_KEY, []))

function validGames(value: unknown): CoachGame[] {
  return Array.isArray(value) ? value.filter((game) => typeof game?.exe === 'string') : []
}

const sameExe = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

// The list with this report in it, the game played last first
export function withReport(list: CoachGame[], { exe, verdict, shown, minutes, found, closed, told }: CoachReport): CoachGame[] {
  const before = list.find((game) => sameExe(game.exe, exe)) ?? { exe }
  const different = !found && verdict !== null && minutes >= LONG_ENOUGH
  const game: CoachGame = {
    ...before,
    quiet: before.quiet || closed || found,
    found: found || (!!before.found && !told), // said once: not again until it's found again
    last: different ? { verdict, shown } : found || told ? undefined : before.last,
  }
  return [game, ...list.filter((other) => !sameExe(other.exe, exe))]
}

function words() {
  const { least, ideal } = settings
  const keys = workingShortcutText('gameCoach')
  const withKeys = (text: string) => (keys ? text.replace('{keys}', keys) : '')
  const sure = t('Keep playing about a minute, to be sure.')
  // A title and a sentence each. Rust fills the {n} that is left: the frames per second last time.
  const messages = {
    measuring: [t('Measuring…'), t('Play a busy part for about 30 seconds.')],
    heavy: [t('Too heavy'), t('Lower the graphics a little.')],
    processor: [t('Held back by the processor'), t('Lower graphics won’t help much. Try view distance, crowds or physics.')],
    ownLimit: [t('Held by your frame limit'), t('Raise it to {n} or more, or keep it if you chose it.', { n: least })],
    room: [t('Room for better graphics'), t('Raise the quality: it should cost few frames.')],
    roomLimit: [t('Room for better graphics'), t('Raise the quality: you should keep the same frames.')],
    overIdeal: [t('Room for better graphics'), t('Raise the quality, or set a frame limit around {n}.', { n: ideal })],
    looksBalanced: [t('Looks balanced'), sure],
    balanced: [`${t('Balanced')} ✓`, t('Keep these settings.')],
    faster: [t('Could be faster'), t('Lower the graphics: each step should give more frames.')],
    fasterLimit: [t('Held by your frame limit'), t('Fine if you chose it. If not, remove it.')],
    looksTop: [t('Looks as fast as it gets'), sure],
    top: [`${t('As fast as it gets')} ✓`, t('Lower graphics won’t give much more.')],
    noCard: [t('No coach on this PC'), t('Needs an NVIDIA card.')],
    lastSlow: [t('Not balanced last time'), t('It was mostly too slow, around {n}.')],
    lastRoom: [t('Not balanced last time'), t('It had room for better graphics, around {n}.')],
    lastFaster: [t('Could be faster'), t('Last time, it stayed under its top, around {n}.')],
  }
  return {
    messages,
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

// For performance_coach_box.rs, with the overlay's own settings (performanceOverlay.ts)
export function coachConfig() {
  return {
    ...settings,
    games: games.map(({ exe, highest, quiet, found, last }) => ({ exe, highest: !!highest, quiet: !!quiet, last: (found && last) || null })),
    words: words(),
  }
}

// Main window only. changed: something Rust has to know.
export function startCoach(changed: () => void) {
  void listen<CoachReport>('coach-game', ({ payload }) => {
    games = withReport(games, payload)
    write(GAMES_KEY, games)
    changed()
  })
  onShortcutsChange(changed)
}
