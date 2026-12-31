// The Reminders tab shows Google Calendar events (calendarEvents.ts); SyncR's own reminders were
// replaced by them (DECISIONS.md, "Reminders become Google Calendar events").

import { clockTime, dayMonth, longDate, nearDay } from './dates'
import { t } from './i18n'

export const REMINDERS_TAB = 'reminders' // the Reminders tab's id among the open tabs (like GAMES_TAB)

// "Today, 18:00", "Tomorrow, 09:00", "Yesterday, 14:30", otherwise "3 November 2026, 14:00".
// allDay (an all-day event, a release day): no time, e.g. "Today", "3 November 2026".
export function formatDue(time: number, allDay = false) {
  const at = allDay ? '' : `, ${clockTime(time)}`
  const day = nearDay(time) ?? longDate(time)
  return `${day}${at}`
}

// The same, short, on a notification: "18:00" today, "Tomorrow, 09:00", "3 Nov, 14:00"
export function dueTime(time: number, allDay = false) {
  const day = nearDay(time) ?? dayMonth(time)
  if (allDay) return day
  return day === t('Today') ? clockTime(time) : `${day}, ${clockTime(time)}`
}
