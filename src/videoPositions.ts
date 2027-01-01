import { useSyncExternalStore } from 'react'
import { read, write } from './localState'

// How far each video got, on this PC. The player window's pages can't call the app, so they send
// it through video_window.rs (video-watch.js, every 5 s). Opening a video again puts this in its address.
export interface VideoPosition {
  t: number // seconds
  length: number
  live?: boolean // saved while the stream was live: more came after, so it's never "nearly done"
}
const KEY = 'syncr.videoPositions'
const KEPT = 200
// Seconds: under this, it starts from the beginning again and isn't Started (user: 3 s, mistakes
// are removed by hand). The player reports every 5 s, so in practice it counts after about 5 s.
const JUST_STARTED = 3
const NEARLY_DONE = 120 // seconds from the end, or NEARLY_DONE_SHARE of it when that's shorter
const NEARLY_DONE_SHARE = 0.05

let positions = read<Record<string, VideoPosition>>(KEY, {})
const listeners = new Set<() => void>()

// Gives back how to undo it (played since: it keeps its new spot)
export function savePosition(videoId: string, position: VideoPosition) {
  const before = positions[videoId]
  const kept = { ...positions }
  delete kept[videoId] // also puts it back as the newest
  kept[videoId] = position
  setPositions(Object.fromEntries(Object.entries(kept).slice(-KEPT)))
  return () => {
    if (positions[videoId] !== position) return
    const back = { ...positions }
    if (before) back[videoId] = before
    else delete back[videoId]
    setPositions(back)
  }
}

// Start over: these start from the beginning again. Gives back how to undo it (one played since
// keeps its new spot).
export function forgetPositions(videoIds: string[]) {
  const before = positions
  setPositions(Object.fromEntries(Object.entries(before).filter(([id]) => !videoIds.includes(id))))
  return () => setPositions({ ...before, ...positions })
}

function setPositions(next: Record<string, VideoPosition>) {
  positions = next
  write(KEY, positions)
  for (const listener of listeners) listener()
}

// It counts as finished: it starts from the beginning again, and may move to Watched (videoPlayer.ts)
export const nearlyDone = ({ t, length }: VideoPosition) => length - t <= Math.min(NEARLY_DONE, length * NEARLY_DONE_SHARE)

const unfinished = (position: VideoPosition | undefined) =>
  position && position.t >= JUST_STARTED && (position.live || !nearlyDone(position)) ? position : null

// Where it would continue, or null when it starts from the beginning
export const resumePosition = (videoId: string) => unfinished(positions[videoId])

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useResumePosition(videoId: string) {
  return unfinished(useSyncExternalStore(subscribe, () => positions[videoId]))
}

// The videos stopped partway, the last one watched first (the Queue's first fill)
export const startedIds = () => Object.keys(positions).filter((id) => unfinished(positions[id])).reverse()

// 1:02:03, or 48:32 under an hour (unless withHours: 0:48:32)
export function videoClock(time: number, withHours = false) {
  const seconds = Math.floor(time)
  const part = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours || withHours ? `${hours}:${part(minutes)}:${part(seconds % 60)}` : `${minutes}:${part(seconds % 60)}`
}
