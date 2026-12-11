import { useLiveQuery } from 'dexie-react-hooks'
import { changed, db } from './db'
import { capitalize, locale, plural, t } from './i18n'
import { clockTime, dayMonth, nearDay, shortDate } from './dates'
import type { PostponeRule } from './postponeTime'

// The quick choices of a reminder card's Postpone (ReminderAlerts.tsx) and the words that show
// them. Timed events: the user's own (Settings → Reminders, synced), at first 10 min · 30 min ·
// 1 h · 3 h · Tomorrow. All-day events (game releases): Tomorrow · In 3 days · Next week, always.
export const TIMED_CHOICES: PostponeRule[] = [
  { kind: 'in', minutes: 10 },
  { kind: 'in', minutes: 30 },
  { kind: 'in', minutes: 60 },
  { kind: 'in', minutes: 180 },
  { kind: 'days', days: 1 },
]
export const ALL_DAY_CHOICES: PostponeRule[] = [
  { kind: 'days', days: 1 },
  { kind: 'days', days: 3 },
  { kind: 'days', days: 7 },
]

// ---------- The user's own quick choices (Settings → Reminders, synced) ----------

const CHOICES_SETTING = 'postpone-choices' // lower case: Dropbox lists file names in lower case
export const MAX_CHOICES = 5

const isWhole = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const timeOk = (time: unknown) => time === undefined || isWhole(time, 0, 24 * 60 - 1)

// A saved choice that a newer or older app version might write differently is checked before use.
// A fixed date is never a quick choice: it would stop working once that day has passed.
function isChoice(rule: unknown): rule is PostponeRule {
  if (!rule || typeof rule !== 'object') return false
  const r = rule as Record<string, unknown>
  if (r.kind === 'in') return isWhole(r.minutes, 1, 366 * 24 * 60)
  if (r.kind === 'days') return isWhole(r.days, 1, 366) && timeOk(r.time)
  if (r.kind === 'weekday') return isWhole(r.weekday, 0, 6) && timeOk(r.time)
  if (r.kind === 'at') return isWhole(r.time, 0, 24 * 60 - 1)
  return false
}

export const canBeChoice = (rule: PostponeRule) => isChoice(rule)
export const sameChoice = (a: PostponeRule, b: PostponeRule) => postponeLabel(a) === postponeLabel(b)

export async function loadPostponeChoices(): Promise<PostponeRule[]> {
  const row = await db.settings.get(CHOICES_SETTING)
  if (!row || !Array.isArray(row.value)) return TIMED_CHOICES
  return row.value.filter(isChoice).slice(0, MAX_CHOICES)
}

export async function savePostponeChoices(choices: PostponeRule[]) {
  const change = { value: choices, updatedAt: Date.now() }
  if (!(await db.settings.update(CHOICES_SETTING, change))) await db.settings.put({ name: CHOICES_SETTING, ...change })
  changed()
}

export const usePostponeChoices = () => useLiveQuery(loadPostponeChoices, [])

// Minutes after midnight → "18:30" in the app's clock format
const clockOf = (minutes: number) => clockTime(new Date(2000, 0, 1, 0, minutes).getTime())

// A quick choice's button: "10 min", "1 h 30", "Tomorrow", "In 3 days", "Next week", "Mon 9:00",
// "18:30", "24 Dec"
export function postponeLabel(rule: PostponeRule): string {
  const withTime = (text: string, time?: number) => (time === undefined ? text : `${text} ${clockOf(time)}`)
  if (rule.kind === 'in') {
    const hours = Math.floor(rule.minutes / 60)
    const minutes = rule.minutes % 60
    if (!hours) return t('{n} min', { n: minutes })
    return minutes ? `${t('{n} h', { n: hours })} ${String(minutes).padStart(2, '0')}` : t('{n} h', { n: hours })
  }
  if (rule.kind === 'days') {
    const text = rule.days === 1 ? t('Tomorrow')
      : rule.days === 7 ? t('Next week')
      : rule.days % 7 === 0 ? plural(rule.days / 7, 'In {n} week', 'In {n} weeks')
      : plural(rule.days, 'In {n} day', 'In {n} days')
    return withTime(text, rule.time)
  }
  if (rule.kind === 'weekday') {
    const name = new Date(2024, 0, 7 + rule.weekday).toLocaleDateString(locale(), { weekday: 'short' }) // 7 Jan 2024: a Sunday
    return withTime(capitalize(name), rule.time)
  }
  if (rule.kind === 'at') return clockOf(rule.time)
  const date = new Date(rule.year ?? new Date().getFullYear(), rule.month - 1, rule.day).getTime()
  return withTime(rule.year ? shortDate(date) : dayMonth(date), rule.time)
}

// "today at 17:42", "Monday 14 Dec at 9:00": when a postponed alert comes back
export function backWhen(until: number) {
  const day = nearDay(until)?.toLowerCase()
    ?? new Date(until).toLocaleDateString(locale(), {
      weekday: 'long', day: 'numeric', month: 'short',
      year: new Date(until).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    })
  return t('{day} at {time}', { day, time: clockTime(until) })
}

// "Back today at 17:42" (a quick choice's tooltip; under the box, the time is bright)
export const backText = (until: number) => t('Back {when}', { when: backWhen(until) })
