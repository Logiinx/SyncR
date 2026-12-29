import { lengthText } from './dates'
import { t } from './i18n'
import { invoke } from './invoke'

// Your sessions of a game (PC; user, 2026-12-29, mockup your-sessions.html, 1C 2A 3A), from the performance
// overlay's recordings. Rust reads the files (performance_sessions.rs), one per run of the game; here the
// runs close together become one session, without the time the game wasn't in front.

export type Held = 'gpu' | 'cpu' | 'fps'
export const HELD: Held[] = ['gpu', 'cpu', 'fps'] // in the order of Run.held

// Times in seconds. shown: the pictures in `played`; real: the game's own frames, in the `realFor` they are known for.
export interface Run {
  file: string // "2026-12-29 00-41-24 larp.txt"
  lasts: number
  played: number
  shown: number
  real: number
  realFor: number
  held: [number, number, number]
  stutters: number
  marks: number
}

export interface RunLine {
  file: string
  points: [from: number, shown: number, real: number | null, held: Held | null][] // one every STEP
  stutters: number[]
  marks: [at: number, clock: string][]
}

export interface Session {
  start: number
  files: string[] // its runs, the first one first
  played: number // s
  shown: number // frames per second
  real: number | null // null: not known, or the game generates none
  held: Record<Held, number> // % of the time played
  stutters: number
  marks: number
}

const APART = 15 * 60 // s between two runs: from then on, another session (user, 2026-12-29)
const BREAK = 60 // s away: from then on, a dotted line
const STEP = 5 // s, as in performance_sessions.rs
const GENERATED = 0.9 // real frames under this part of all: some are generated

// When a run began, from its file's name (the PC's clock then)
export function startOf(file: string): number {
  const [year, month, day, hour, minute, second] = file.slice(0, 19).split(/[- ]/).map(Number)
  return new Date(year, month - 1, day, hour, minute, second).getTime()
}

// The newest first. runs: the oldest first, as Rust gives them.
export function sessionsOf(runs: Run[]): Session[] {
  const groups: Run[][] = []
  for (const run of runs) {
    const last = groups.at(-1)?.at(-1)
    if (last && startOf(run.file) - startOf(last.file) < (last.lasts + APART) * 1000) groups.at(-1)!.push(run)
    else groups.push([run])
  }
  return groups.map(sessionOf).reverse()
}

function sessionOf(runs: Run[]): Session {
  const sum = (of: (run: Run) => number) => runs.reduce((total, run) => total + of(run), 0)
  const played = sum((run) => run.played)
  const shown = sum((run) => run.shown) / played
  const realFor = sum((run) => run.realFor)
  const real = realFor > 0 ? sum((run) => run.real) / realFor : null
  const part = (index: number) => (sum((run) => run.held[index]) / played) * 100
  return {
    start: startOf(runs[0].file),
    files: runs.map((run) => run.file),
    played,
    shown,
    real: real !== null && real < shown * GENERATED ? real : null,
    held: { gpu: part(0), cpu: part(1), fps: part(2) },
    stutters: sum((run) => run.stutters),
    marks: sum((run) => run.marks),
  }
}

export interface LinePoint {
  x: number // s played before it
  lasts: number // s
  at: number // the PC's clock
  shown: number
  real: number | null
  held: Held | null
  afterBreak: boolean // its line doesn't go on from the one before
}

export interface SessionLine {
  points: LinePoint[]
  played: number // s, up to the end of the last point
  breaks: number[] // like x
  stutters: number[]
  marks: { x: number; clock: string }[]
}

// The runs of a session end to end, only what was played
export function lineOf(lines: RunLine[]): SessionLine {
  const line: SessionLine = { points: [], played: 0, breaks: [], stutters: [], marks: [] }
  for (const run of [...lines].sort((a, b) => startOf(a.file) - startOf(b.file))) {
    const start = startOf(run.file)
    const places: { from: number; x: number }[] = []
    for (const [from, shown, real, held] of run.points) {
      const before = places.at(-1)
      const afterBreak = line.points.length > 0 && (!before || from - (before.from + STEP) >= BREAK)
      if (afterBreak) line.breaks.push(line.played)
      // Some loading screens make more frames than they show: nothing generated then
      line.points.push({ x: line.played, lasts: STEP, at: start + from * 1000, shown, real: real === null ? null : Math.min(real, shown), held, afterBreak })
      places.push({ from, x: line.played })
      line.played += STEP
    }
    if (!places.length) continue
    // Where a moment of the run is on the line: just after what was played before it
    const placeOf = (at: number) => {
      const place = places.findLast(({ from }) => from <= at) ?? places[0]
      return place.x + Math.min(STEP, Math.max(0, at - place.from))
    }
    line.stutters.push(...run.stutters.map(placeOf))
    line.marks.push(...run.marks.map(([at, clock]) => ({ x: placeOf(at), clock })))
  }
  return line
}

// A long session has more points than there's room for: neighbours become one, never across a break.
// most: how many fit.
export function thinned(points: LinePoint[], most: number): LinePoint[] {
  const size = Math.ceil(points.length / Math.max(1, most))
  if (size === 1) return points
  const parts: LinePoint[][] = []
  for (const point of points) {
    const last = parts.at(-1)
    if (last && last.length < size && !point.afterBreak) last.push(point)
    else parts.push([point])
  }
  const mean = (numbers: number[]) => numbers.reduce((sum, number) => sum + number, 0) / numbers.length
  return parts.map((part) => {
    const real = part.flatMap((point) => point.real ?? [])
    const times = (held: Held | null) => part.filter((point) => point.held === held).length
    return {
      ...part[0],
      lasts: part.length * STEP,
      shown: mean(part.map((point) => point.shown)),
      real: real.length ? mean(real) : null,
      held: part.map((point) => point.held).reduce((longest, held) => (times(held) > times(longest) ? held : longest)),
    }
  })
}

// "45 s", "26 min", "1 h 05"
export const playedText = (seconds: number) => (seconds < 60 ? t('{n} s', { n: Math.round(seconds) }) : lengthText(Math.round(seconds / 60)))

// exe: the game's file name
export const readSessions = async (exe: string) => sessionsOf(await invoke<Run[]>('performance_sessions', { exe }))
export const readSessionLine = async (session: Session) => lineOf(await invoke<RunLine[]>('performance_session_line', { files: session.files }))
