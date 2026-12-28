import type { Icons } from './appIcons'
import { gameName, type CoachGame } from './coach'
import { invoke } from './invoke'
import { sameExe } from './openApps'
import type { LeftOutGame } from './performanceOverlay'

// The performance overlay's recordings (PC; user, 2026-12-27, mockup game-recordings.html, A): what the
// coach saw and said in each game, in small files on this PC, to make its rules better. Written by Rust
// (performance_record.rs) while `record` is on (performanceOverlay.ts).

export interface Recordings {
  sessions: number
  bytes: number
  games: { name: string; sessions: number; bytes: number }[] // the most recorded first; name: its program's, without ".exe"
}

// A line of the list (RecordingSettings.tsx): a game with recordings, or one never recorded
export interface RecordedGame {
  exe: string
  name: string
  icons: Icons
  saved?: Recordings['games'][number] // none: nothing saved
  never: boolean
}

const same = (exe: string) => (game: { exe: string }) => sameExe(game.exe, exe)

// The games saved, then those never recorded that have nothing saved. kept: others that stay in the
// list for now. Their names and icons: the coach's, else as they were added, else the file's name.
export function recordedGames(saved: Recordings['games'], never: LeftOutGame[], coach: CoachGame[], kept: LeftOutGame[] = []): RecordedGame[] {
  const line = (exe: string, about?: Recordings['games'][number]): RecordedGame => {
    const [known, added] = [coach.find(same(exe)), [...never, ...kept].find(same(exe))]
    const name = known?.name ?? added?.name ?? gameName({ exe })
    return { exe, name, icons: { ...added?.icons, ...known?.icons }, saved: about, never: never.some(same(exe)) }
  }
  const lines = saved.map((game) => line(/\.exe$/i.test(game.name) ? game.name : `${game.name}.exe`, game))
  for (const { exe } of [...never, ...kept]) if (!lines.some(same(exe))) lines.push(line(exe))
  return lines
}

export const readRecordings = () => invoke<Recordings>('performance_recordings')
export const openRecordings = () => invoke('performance_recordings_open')
// game: only this one's (its name in `games`)
export const deleteRecordings = (game?: string) => invoke('performance_recordings_delete', { game })
