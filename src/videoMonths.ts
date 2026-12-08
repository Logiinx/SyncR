import { monthName, monthTitle } from './dates'
import { t } from './i18n'

// To watch's list by month added (DECISIONS.md "To watch, folders and suggestions"): the last 12
// months each have their own heading (with the year when it isn't this one), older ones share
// "Earlier". Newest month first, newest video first in each.

export const EARLIER = 'earlier' // i18n-ok

const RECENT_MONTHS = 12

// A month's key: "2026-12", or EARLIER
export function monthKey(time: number, now = Date.now()) {
  const date = new Date(time)
  const today = new Date(now)
  const back = (today.getFullYear() - date.getFullYear()) * 12 + today.getMonth() - date.getMonth()
  if (back >= RECENT_MONTHS) return EARLIER
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}` // i18n-ok
}

export function monthLabel(key: string, now = Date.now()) {
  if (key === EARLIER) return t('Earlier')
  const [year, month] = key.split('-').map(Number)
  const date = new Date(year, month - 1, 1)
  if (year === new Date(now).getFullYear()) {
    const name = monthName(date)
    return name.charAt(0).toUpperCase() + name.slice(1)
  }
  return monthTitle(date)
}

// The videos in their months, newest month first (Earlier last), newest added first in each
export function byMonth<T extends { addedAt: number }>(videos: T[], now = Date.now()) {
  const months = new Map<string, T[]>()
  for (const video of [...videos].sort((a, b) => b.addedAt - a.addedAt)) {
    const key = monthKey(video.addedAt, now)
    const list = months.get(key)
    if (list) list.push(video)
    else months.set(key, [video])
  }
  return [...months].map(([key, list]) => ({ key, videos: list }))
}
