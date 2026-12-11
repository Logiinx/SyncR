import { capitalize, locale, plural, t } from './i18n'
import { clockTime, dayMonth, nearDay, shortDate } from './dates'
import type { PostponeRule } from './postponeTime'

// The quick choices of a reminder card's Postpone (ReminderAlerts.tsx) and the words that show
// them. Timed events: 10 min · 30 min · 1 h · 3 h · Tomorrow (step 3: the user's own, Settings →
// Reminders). All-day events (game releases): Tomorrow · In 3 days · Next week, always.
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
