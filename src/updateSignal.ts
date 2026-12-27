import { instantOn } from './instantMail'
import { read, write } from './localState'
import { isNewer } from './releaseNotes'

// Instant updates (PC): once a release is published, GitHub drops a note in instant mail's queue
// (update-signal.yml → instantMail.ts → the 'update-signal' event → UpdateButton.tsx). Once a
// note has come, the chosen check (Settings → App) only runs every 6 hours, as a
// safety net. If a quiet check then finds a version no note announced, the notes have stopped
// (key removed, setup changed): the chosen check comes back until the next note. Same while an
// announced version isn't found yet (offline just then, GitHub in trouble).
// Stored per PC, never synced.

const KEY = 'syncr.update.signal'
// version: the last real one announced; cameAt: when its note came; foundAt: when a check found it
type Signal = { working: boolean; version: string; cameAt?: number; foundAt?: number }

const load = () => read<Signal>(KEY, { working: false, version: '' })
const bare = (version: string) => version.trim().replace(/^v/, '')

// Notes come in and the release sends them
export const signalsWork = () => instantOn() && load().working

// Announced, newer than this SyncR, and no check has found it yet
const waiting = ({ version, foundAt }: Signal) => !foundAt && isNewer(version, __APP_VERSION__)

// A note came: "test" from the workflow's button proves the chain, but announces no version.
// Returns true if it announces a new version for the first time (the queue can send a note twice).
export function noteSignal(version: string) {
  const signal = load()
  const announced = bare(version)
  if (!announced || announced === 'test' || announced === signal.version) {
    write(KEY, { ...signal, working: true })
    return false
  }
  const next = { working: true, version: announced, cameAt: Date.now() }
  write(KEY, next)
  return waiting(next)
}

// A check found this version. An older one than announced: GitHub's "latest" file isn't updated
// yet, the notes work. quiet: not the check at start-up nor "Check for updates", which can be
// ahead of the note.
export function noteFound(version: string, quiet: boolean) {
  const signal = load()
  const found = waiting(signal) && !isNewer(signal.version, version) ? { ...signal, foundAt: Date.now() } : signal
  const missed = quiet && signal.working && isNewer(version, signal.version)
  if (missed || found !== signal) write(KEY, missed ? { ...found, working: false } : found)
}

// The last note, for Settings: null before the first one, or if its version came another way
export function lastNote() {
  const signal = load()
  const { version, cameAt, foundAt } = signal
  return cameAt && (foundAt || waiting(signal)) ? { version, cameAt, foundAt } : null
}

// Minutes between quiet checks: the chosen ones, or 6 hours while the notes work and nothing
// announced is still to be found (never more often than chosen; 0 = only at start-up)
export function checkEvery(chosen: number) {
  return signalsWork() && !waiting(load()) && chosen > 0 ? Math.max(chosen, 360) : chosen
}

// ---------- The looks after a note ----------

export const MIN_GAP_MS = 60_000 // a repeated note, or a phone coming back: at most one look a minute
// A version announced for the first time is looked for at once, then again soon (GitHub's "latest"
// file can lag, a look can fail), until found. At most one such series starts a minute.
const AFTER_NOTE_MS = [0, 10_000, 20_000, 40_000, 60_000, 180_000]

// look: checks now; lastLook: when it last did; found: the newest version found so far ('' = none)
export function noteLooks({ look, lastLook, found }: { look: () => void; lastLook: () => number; found: () => string }) {
  let series: number[] = []
  let single = 0
  let lastSeries = 0
  const nextMinute = () => Math.min(MIN_GAP_MS, Math.max(0, lastLook() + MIN_GAP_MS - Date.now()))
  return {
    came(announced: string) {
      const first = noteSignal(announced)
      const known = () => !!found() && !isNewer(announced, found())
      if (known()) return noteFound(found(), false)
      if (!first) {
        // A test, or a note sent twice: one look
        window.clearTimeout(single)
        single = window.setTimeout(() => !known() && look(), nextMinute())
        return
      }
      const start = Date.now() - lastSeries >= MIN_GAP_MS ? 0 : nextMinute()
      if (start === 0) lastSeries = Date.now()
      series.forEach((id) => window.clearTimeout(id))
      series = AFTER_NOTE_MS.map((after) => window.setTimeout(() => !known() && look(), start + after))
    },
    stop() {
      window.clearTimeout(single)
      series.forEach((id) => window.clearTimeout(id))
    },
  }
}
