import { t } from './i18n'
import { byMonth } from './videoMonths'

// To watch's list in groups (user, 2026-12-25, mockup video-tab-redesign-2.html 3): Newest = one group,
// Length = by how long a video is, Channel = a group per channel. Months: only from the More menu.
export type GroupBy = 'newest' | 'length' | 'channel' | 'months'

export interface VideoGroup<T> {
  key: string
  videos: T[] // newest added first
}

const QUICK = 20 * 60 // seconds
const LONG = 60 * 60

type LengthKey = 'quick' | 'episode' | 'long'
const LENGTHS: LengthKey[] = ['quick', 'episode', 'long']

// A stream still live has no end yet: a long one
export function lengthKey(video: { duration: number; live?: boolean }): LengthKey {
  if (video.live || video.duration >= LONG) return 'long'
  return video.duration < QUICK ? 'quick' : 'episode'
}

export function lengthLabel(key: string) {
  if (key === 'quick') return t('Quick, under 20 min')
  return key === 'episode' ? t('An episode, 20 to 60 min') : t('A long one, over 1 h')
}

// Channels: the one with the latest added video first. No empty group.
export function groupVideos<T extends { addedAt: number; duration: number; live?: boolean }>(videos: T[], by: GroupBy, channelOf: (video: T) => string): VideoGroup<T>[] {
  if (by === 'months') return byMonth(videos)
  const sorted = [...videos].sort((a, b) => b.addedAt - a.addedAt)
  if (by === 'newest') return sorted.length ? [{ key: 'newest', videos: sorted }] : []
  const keyOf = by === 'length' ? lengthKey : channelOf
  const groups = new Map<string, T[]>(by === 'length' ? LENGTHS.map((key) => [key, []]) : [])
  for (const video of sorted) groups.set(keyOf(video), [...(groups.get(keyOf(video)) ?? []), video])
  return [...groups].flatMap(([key, list]) => (list.length ? [{ key, videos: list }] : []))
}
