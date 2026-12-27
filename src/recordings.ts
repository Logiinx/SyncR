import { invoke } from '@tauri-apps/api/core'

// The performance overlay's recordings (PC; user, 2026-12-27, mockup game-recordings.html, A): what the
// coach saw and said in each game, in small files on this PC, to make its rules better. Written by Rust
// (performance_record.rs) while `record` is on (performanceOverlay.ts).

export interface Recordings {
  sessions: number
  games: number
  bytes: number
}

export const readRecordings = () => invoke<Recordings>('performance_recordings')
export const openRecordings = () => invoke('performance_recordings_open')
export const deleteRecordings = () => invoke('performance_recordings_delete')
