import { expect, test } from 'vitest'
import fc from 'fast-check'
import { postponeUntil, readPostpone } from '../src/postponeTime'

// The reminder cards' Postpone box (postponeTime.ts): what a typed text means, in English and
// French, and when the alert then comes back.

const MINUTE = 60 * 1000
const now = new Date(2026, 11, 11, 15, 0).getTime() // Friday, December 11 2026, 15:00
const alertAt = new Date(2026, 11, 11, 9, 0).getTime() // the alert was due at 9:00
const local = (month: number, day: number, hour: number, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime()
const until = (text: string) => {
  const rule = readPostpone(text)
  return rule && postponeUntil(rule, now, alertAt)
}

test('durations', () => {
  expect(new Date(now).getDay()).toBe(5) // the cases below count from a Friday
  const cases: [string, number][] = [
    ['45', 45], ['3h', 180], ['3 h', 180], ['1h30', 90], ['1h 30', 90], ['1 h 30 min', 90], ['90 min', 90],
    ['90m', 90], ['90 mn', 90], ['1.5h', 90], ['1,5 h', 90], ['in 2 hours', 120], ['dans 20 min', 20],
    ['2 heures', 120], ['1 hour and 30 minutes', 90], ['1 heure et 30', 90], ['an hour', 60], ['une heure', 60],
    ['half an hour', 30], ['une demi-heure', 30], ['dans une demi-heure', 30], ['12h', 720], ['24h', 1440],
    ['dans 18h', 18 * 60], ['in 1:30', 90], ['IN 2 HOURS', 120], ['  45  ', 45],
  ]
  for (const [text, minutes] of cases) expect(until(text), text).toBe(now + minutes * MINUTE)
})

test('times of day', () => {
  const cases: [string, number][] = [
    ['18:30', local(12, 11, 18, 30)], ['18h30', local(12, 11, 18, 30)], ['18h', local(12, 11, 18)],
    ['at 9', local(12, 12, 9)], ['à 9h', local(12, 12, 9)], ['a 9h', local(12, 12, 9)], ['à9h', local(12, 12, 9)],
    ['6pm', local(12, 11, 18)], ['6:30 pm', local(12, 11, 18, 30)], ['12am', local(12, 12, 0)], ['12pm', local(12, 12, 12)],
    ['noon', local(12, 12, 12)], ['midi', local(12, 12, 12)], ['vers 16h', local(12, 11, 16)], ['14:00', local(12, 12, 14)],
  ]
  for (const [text, time] of cases) expect(until(text), text).toBe(time)
})

test('days', () => {
  const cases: [string, number][] = [
    ['tomorrow', local(12, 12, 9)], ['Demain', local(12, 12, 9)], ['demain 9h', local(12, 12, 9)],
    ['demain à 18h30', local(12, 12, 18, 30)], ['tomorrow at 6pm', local(12, 12, 18)], ['tomorrow 9', local(12, 12, 9)],
    ['9h demain', local(12, 12, 9)], ['après-demain', local(12, 13, 9)], ['day after tomorrow 10', local(12, 13, 10)],
    ["aujourd'hui 18h", local(12, 11, 18)], ['today 18:00', local(12, 11, 18)], ['demain midi', local(12, 12, 12)],
    ['mon', local(12, 14, 9)], ['mon 9', local(12, 14, 9)], ['lundi à 18h', local(12, 14, 18)], ['Lundi', local(12, 14, 9)],
    ['next monday', local(12, 14, 9)], ['lundi prochain', local(12, 14, 9)], ['fri', local(12, 18, 9)],
    ['vendredi 10h', local(12, 18, 10)], ['mar', local(12, 15, 9)], ['mardi 8:30', local(12, 15, 8, 30)],
    ['sam 10h', local(12, 12, 10)], ['dimanche', local(12, 13, 9)],
    ['next week', local(12, 18, 9)], ['la semaine prochaine', local(12, 18, 9)], ['in a week', local(12, 18, 9)],
    ['3 days', local(12, 14, 9)], ['dans 3 jours', local(12, 14, 9)], ['3j', local(12, 14, 9)], ['2 weeks', local(12, 25, 9)],
    ['in 3 days at 18h', local(12, 14, 18)], ['dans 3 jours à 9h', local(12, 14, 9)],
  ]
  for (const [text, time] of cases) expect(until(text), text).toBe(time)
})

test('dates (day/month)', () => {
  const cases: [string, number][] = [
    ['24/12', local(12, 24, 9)], ['24/12 18h', local(12, 24, 18)], ['24/12 9:30', local(12, 24, 9, 30)],
    ['24.12', local(12, 24, 9)], ['24 déc', local(12, 24, 9)], ['24 dec', local(12, 24, 9)], ['24 décembre 10h', local(12, 24, 10)],
    ['dec 24', local(12, 24, 9)], ['dec 24 18h', local(12, 24, 18)], ['december 24 6pm', local(12, 24, 18)],
    ['le 24 décembre à 10h', local(12, 24, 10)], ['5/1', local(1, 5, 9, 0, 2027)], ['5 janvier', local(1, 5, 9, 0, 2027)],
    ['24 mar', local(3, 24, 9, 0, 2027)], ['2 mars', local(3, 2, 9, 0, 2027)], ['3/2/2027', local(2, 3, 9, 0, 2027)],
    ['3/2/27 14h', local(2, 3, 14, 0, 2027)], ['11/12 18h', local(12, 11, 18)],
  ]
  for (const [text, time] of cases) expect(until(text), text).toBe(time)
})

test('not understood', () => {
  for (const text of ['', '   ', 'blah', '0', 'min', 'h', '25:00', '18:75', '13pm', 'demain blah', 'lundi 25h', '3 apples', 'in', 'à']) {
    expect(readPostpone(text), text).toBeUndefined()
  }
})

test('understood, but no such time to come back', () => {
  for (const text of ['31/2', '30/02', '11/12 9h', "aujourd'hui", 'today 14h', '3/2/2025', '2 years', '400 days', '1/1/2028']) {
    expect(until(text), text).toBeUndefined()
  }
})

test('always ahead, at most a year, and never throws', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.integer({ min: 0, max: 400 * 24 * 60 }), (text, offset) => {
      const rule = readPostpone(text)
      if (!rule) return
      const back = postponeUntil(rule, now + offset * MINUTE, alertAt)
      if (back !== undefined) {
        expect(back).toBeGreaterThan(now + offset * MINUTE)
        expect(back - (now + offset * MINUTE)).toBeLessThanOrEqual(366 * 24 * 60 * MINUTE)
      }
    }),
  )
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 9999 }), (minutes) => {
      expect(until(String(minutes))).toBe(now + minutes * MINUTE)
    }),
  )
})

test('"1er", "24th": a day of the month as it’s written', () => {
  const cases: [string, number][] = [
    ['1er janvier', local(1, 1, 9, 0, 2027)], ['le 1er janvier à 18h', local(1, 1, 18, 0, 2027)], ['24th dec', local(12, 24, 9)],
    ['jan 1st', local(1, 1, 9, 0, 2027)], ['dec 24th 18h', local(12, 24, 18)], ['january 2nd at 6pm', local(1, 2, 18, 0, 2027)],
  ]
  for (const [text, time] of cases) expect(until(text), text).toBe(time)
  for (const text of ['1er', 'le 1er', '3rd']) expect(readPostpone(text), text).toBeUndefined()
})

test('a number of days no calendar has: no time, not an unreadable one', () => {
  for (const text of ['999999999 days', 'dans 999999999 semaines']) expect(until(text), text).toBeUndefined()
})

test('29 February of the coming year', () => {
  const rule = readPostpone('29/2')!
  expect(postponeUntil(rule, new Date(2027, 5, 1, 15).getTime(), alertAt)).toBe(new Date(2028, 1, 29, 9).getTime())
})
