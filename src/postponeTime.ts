// What the Postpone box of a reminder card understands (ReminderAlerts.tsx), also used for the
// quick choices of Settings → Reminders. English and French whatever the app's language, accents
// and capitals optional:
//   45 · 3h · 1h30 · 90 min · 1.5 h · in 2 hours · dans 20 min · a week · une demi-heure
//   18:30 · 18h30 · 18h · at 9 · à 9h · 6pm · noon / midi
//   tomorrow · demain 9h · after tomorrow · mon 9 · lundi à 18h · next week · in 3 days
//   24/12 · 24/12 9:00 · 24 déc · dec 24 18h · 24/12/2027 · 1er janvier · dec 24th
// Reading rules (DECISIONS.md, 2026-12-11): a bare number = minutes. "3h", "1h30" = a duration up
// to 12 h; from 13 ("18h", "18h30") a time of day. "in"/"dans" makes it a duration, "at"/"à" a
// time. A day without a time keeps the alert's own time of day (like Tomorrow always did). Dates
// are day/month. A time already past today = tomorrow.

export type PostponeRule =
  | { kind: 'in'; minutes: number } // from now
  | { kind: 'days'; days: number; time?: number } // tomorrow = 1; time: minutes after midnight
  | { kind: 'weekday'; weekday: number; time?: number } // 0 = Sunday; always a coming day, never today
  | { kind: 'at'; time: number } // today, or tomorrow if that time has passed
  | { kind: 'date'; day: number; month: number; year?: number; time?: number } // month 1–12

const MINUTE_MS = 60 * 1000
const MAX_AHEAD_MS = 366 * 24 * 60 * MINUTE_MS

const UNITS: Record<string, number> = {}
const unit = (minutes: number, words: string) => words.split(' ').forEach((word) => (UNITS[word] = minutes))
unit(1, 'm mn min mins minute minutes') // i18n-ok
unit(60, 'h hr hrs hour hours heure heures') // i18n-ok
unit(24 * 60, 'd j day days jour jours') // i18n-ok
unit(7 * 24 * 60, 'w wk wks week weeks sem semaine semaines') // i18n-ok

const DAY_WORDS: [string, number][] = [
  ['day after tomorrow', 2], ['after tomorrow', 2], ['apres-demain', 2], ['apres demain', 2], // i18n-ok
  ['tomorrow', 1], ['tmrw', 1], ['tmr', 1], ['demain', 1],
  ["aujourd'hui", 0], ['aujourdhui', 0], ['auj', 0], ['today', 0], // i18n-ok
]

// Index = day of the week (0 = Sunday)
const WEEKDAYS = [
  'sun sunday dim dimanche', // i18n-ok
  'mon monday lun lundi', // i18n-ok
  'tue tues tuesday mar mardi', // i18n-ok
  'wed weds wednesday mer mercredi', // i18n-ok
  'thu thur thurs thursday jeu jeudi', // i18n-ok
  'fri friday ven vendredi', // i18n-ok
  'sat saturday sam samedi', // i18n-ok
].map((words) => words.split(' '))

// Index + 1 = month. "mar" is also Tuesday in French: as a month only after its day ("24 mar")
const MONTHS = [
  'jan january janv janvier', // i18n-ok
  'feb february fev fevr fevrier', // i18n-ok
  'mar march mars', // i18n-ok
  'apr april avr avril', // i18n-ok
  'may mai', // i18n-ok
  'jun june juin', // i18n-ok
  'jul july juil juillet', // i18n-ok
  'aug august aout', // i18n-ok
  'sep sept september septembre', // i18n-ok
  'oct october octobre', // i18n-ok
  'nov november novembre', // i18n-ok
  'dec december decembre', // i18n-ok
].map((words) => words.split(' '))

const weekdayOf = (word: string) => WEEKDAYS.findIndex((words) => words.includes(word))
const monthOf = (word: string) => MONTHS.findIndex((words) => words.includes(word)) + 1 // 0: none

function normalize(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/(^|\s)à(?=\s|\d|$)/g, '$1at ') // "à 9h": before the accents go ("a" is a word too)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // the accents, once split from their letters
    .replace(/\s+/g, ' ')
    .trim()
}

// "18:30", "18h30", "18h", "6pm", "6:30 pm", "noon"; a bare "9" only when told it's a time
// ("at 9", "tomorrow 9"). Minutes after midnight.
function readClock(text: string, bareIsHour: boolean): number | undefined {
  if (text === 'noon' || text === 'midi') return 12 * 60
  if (text === 'midnight' || text === 'minuit') return 0
  const match = text.match(/^(\d{1,2})(?: ?(h|:) ?(\d{2})?)? ?(am|pm)?$/)
  if (!match) return undefined
  const [, hourText, separator, minuteText, half] = match
  if (separator === ':' && !minuteText) return undefined
  if (!separator && !half && !bareIsHour) return undefined
  let hour = Number(hourText)
  const minute = Number(minuteText ?? 0)
  if (half) {
    if (hour < 1 || hour > 12) return undefined
    hour = (hour % 12) + (half === 'pm' ? 12 : 0)
  }
  if (hour > 23 || minute > 59) return undefined
  return hour * 60 + minute
}

// "45", "3h", "1h30", "1 hour 30", "1.5 h", "2 days", "1h 15 min". Only days/weeks (whole ones):
// a 'days' rule, so the alert's time of day stays.
function readDuration(text: string, forced: boolean): PostponeRule | undefined {
  const clock = text.match(/^(\d{1,2}):(\d{2})$/) // "in 1:30"
  if (clock) return forced && Number(clock[2]) < 60 ? inMinutes(Number(clock[1]) * 60 + Number(clock[2])) : undefined
  const hours = text.match(/^(\d{1,2}) ?h ?(\d{2})?$/)
  if (hours && !forced && Number(hours[1]) >= 13 && Number(hours[1]) <= 23) return undefined // "18h30": a time
  const group = /(\d+(?:[.,]\d+)?) ?([a-z]+)? ?/y
  let total = 0
  let groups = 0
  let lastUnit = 0
  let onlyDays = true
  while (group.lastIndex < text.length) {
    const start = group.lastIndex
    const match = group.exec(text)
    if (!match || match.index !== start) return undefined
    const amount = Number(match[1].replace(',', '.'))
    let size: number | undefined
    if (match[2]) size = UNITS[match[2]]
    else if (lastUnit === 60) size = 1 // "1h30": the minutes
    else if (groups === 0 && group.lastIndex >= text.length && Number.isInteger(amount)) size = 1 // "45"
    if (!size) return undefined
    if (size < 24 * 60 || !Number.isInteger(amount)) onlyDays = false
    total += amount * size
    lastUnit = size
    groups++
  }
  if (groups === 0) return undefined
  if (onlyDays) return total > 0 ? { kind: 'days', days: total / (24 * 60) } : undefined
  return inMinutes(Math.round(total))
}

const inMinutes = (minutes: number): PostponeRule | undefined => (minutes >= 1 ? { kind: 'in', minutes } : undefined)

// A day in the text: a date, "tomorrow", a weekday or "3 days". What's left must be its time.
function readDay(text: string): PostponeRule | undefined {
  const withTime = (rule: PostponeRule, rest: string): PostponeRule | undefined => {
    rest = rest.replace(/\s+/g, ' ').trim()
    if (!rest) return rule
    const time = readClock(rest, true)
    return time === undefined ? undefined : { ...rule, time } as PostponeRule
  }
  const cut = (match: RegExpMatchArray) => text.slice(0, match.index) + ' ' + text.slice(match.index! + match[0].length)

  const numeric = text.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{4}|\d{2}))?\b/)
  if (numeric) return withTime(dateRule(numeric[1], numeric[2], numeric[3]), cut(numeric))
  const dayFirst = text.match(/\b(\d{1,2}) ([a-z]+)(?: (\d{4}))?\b/)
  if (dayFirst && monthOf(dayFirst[2])) return withTime(dateRule(dayFirst[1], String(monthOf(dayFirst[2])), dayFirst[3]), cut(dayFirst))
  const monthFirst = text.match(/\b([a-z]+) (\d{1,2})(?: (\d{4}))?\b(?! ?(?:h|:|am|pm))/)
  if (monthFirst && monthFirst[1] !== 'mar' && monthOf(monthFirst[1])) {
    return withTime(dateRule(monthFirst[2], String(monthOf(monthFirst[1])), monthFirst[3]), cut(monthFirst))
  }
  for (const [word, days] of DAY_WORDS) {
    const match = text.match(new RegExp(`(^|\\s)${word}(?=\\s|$)`))
    if (match) return withTime({ kind: 'days', days }, cut(match))
  }
  for (const match of text.matchAll(/[a-z]+/g)) {
    const weekday = weekdayOf(match[0])
    if (weekday >= 0) return withTime({ kind: 'weekday', weekday }, cut(match))
  }
  const count = text.match(/\b(\d+) ?([a-z]+)\b/)
  if (count && (UNITS[count[2]] ?? 0) >= 24 * 60) {
    return withTime({ kind: 'days', days: Number(count[1]) * (UNITS[count[2]] / (24 * 60)) }, cut(count))
  }
  return undefined
}

function dateRule(dayText: string, monthText: string, yearText?: string): PostponeRule {
  const year = yearText ? Number(yearText.length === 2 ? `20${yearText}` : yearText) : undefined
  return year === undefined
    ? { kind: 'date', day: Number(dayText), month: Number(monthText) }
    : { kind: 'date', day: Number(dayText), month: Number(monthText), year }
}

// The text typed in the box → what it means, or undefined if it isn't understood
export function readPostpone(input: string): PostponeRule | undefined {
  let text = normalize(input)
  text = text.replace(/\b(?:(?:une|a|an) )?(?:demi-heure|demi heure|half (?:an )?hour)\b/g, '30 min')
  text = text.replace(/\b(?:next week|semaine prochaine)\b/g, '1 week')
  let duration = false
  let clock = false
  text = text.replace(/\b(?:in|dans)\b/g, () => ((duration = true), ' '))
  text = text.replace(/\b(?:at|vers)\b|(?:^|\s)a(?= ?\d)/g, () => ((clock = true), ' ')) // "a 9h": "à" without its accent
  text = text.replace(/\b(?:the|le|la|on|next|prochain|prochaine|and|et)\b/g, ' ')
  text = text.replace(/\b(?:an?|une?) (?=[a-z])/g, '1 ') // "a week", "une heure"
  text = text.replace(/\s+/g, ' ').trim()
  // "1er janvier", "24th dec", "dec 24th": only next to a month ("1er" alone isn't 1 minute)
  text = text.replace(/\b(\d{1,2})(?:er|st|nd|rd|th) ([a-z]+)/, (all, day, word) => (monthOf(word) ? `${day} ${word}` : all))
  text = text.replace(/\b([a-z]+) (\d{1,2})(?:er|st|nd|rd|th)\b/, (all, word, day) => (monthOf(word) ? `${word} ${day}` : all))
  if (!text) return undefined
  if (!clock) {
    const rule = readDuration(text, duration)
    if (rule) return rule
  }
  if (!duration) {
    const time = readClock(text, clock)
    if (time !== undefined) return { kind: 'at', time }
  }
  return readDay(text)
}

// Whether the text means a moment counted from now ("tomorrow", "in 3 days", "next week"), and not just
// a length of time ("3 days"): moving an event (moveTime.ts) counts those from the event itself
export function countsFromNow(input: string) {
  const text = normalize(input)
  return /(^|\s)(in|dans|next week|semaine prochaine)(?=\s|$)/.test(text)
    || DAY_WORDS.some(([word]) => new RegExp(`(^|\\s)${word}(?=\\s|$)`).test(text))
}

const minutesOfDay = (time: number) => {
  const date = new Date(time)
  return date.getHours() * 60 + date.getMinutes()
}

// When the rule brings the alert back, from now. alertAt: when the alert was due (its time of
// day is kept by a day without a time). undefined: in the past, more than a year away, or no such
// date (31/02).
export function postponeUntil(rule: PostponeRule, now: number, alertAt: number): number | undefined {
  const at = (date: Date, time: number) => {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    day.setHours(0, time, 0, 0)
    return day.getTime()
  }
  const today = new Date(now)
  const ownTime = (time?: number) => time ?? minutesOfDay(alertAt)
  let until: number
  if (rule.kind === 'in') until = now + rule.minutes * MINUTE_MS
  else if (rule.kind === 'days') {
    until = at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + rule.days), ownTime(rule.time))
  } else if (rule.kind === 'weekday') {
    const ahead = (rule.weekday - today.getDay() + 7) % 7 || 7
    until = at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead), ownTime(rule.time))
  } else if (rule.kind === 'at') {
    until = at(today, rule.time)
    if (until <= now) until = at(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1), rule.time)
  } else {
    const dateIn = (year: number) => {
      const date = new Date(year, rule.month - 1, rule.day)
      return date.getMonth() === rule.month - 1 ? at(date, ownTime(rule.time)) : undefined
    }
    let found = dateIn(rule.year ?? today.getFullYear())
    // A day already over (or 29/02, not in this year): next year's. Today at a time already past
    // stays in the past.
    if (rule.year === undefined && (found === undefined || found < at(today, 0))) found = dateIn(today.getFullYear() + 1)
    if (found === undefined) return undefined
    until = found
  }
  // Written so that a number of days no calendar has (NaN) is refused too
  return until > now && until - now <= MAX_AHEAD_MS ? until : undefined
}
