import { expect, test } from 'vitest'
import { canMoveTo, daysAfter, onDay, readMove } from '../src/moveTime'

// The Move list of an event's menu (moveTime.ts): where the typed text sends the event.

const local = (month: number, day: number, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime()
const now = local(12, 22, 15) // Tuesday, December 22 2026, 15:00
const timed = { start: local(12, 24, 14, 30), allDay: false } // Thursday
const allDay = { start: local(12, 24), allDay: true }

function check(event: typeof timed, cases: [string, number | string][]) {
  for (const [text, wanted] of cases) {
    const read = readMove(text, event, now)
    expect('start' in read ? read.start : read.problem, text).toBe(wanted)
  }
}

test('lengths of time count from the event', () => {
  check(timed, [
    ['1 day', local(12, 25, 14, 30)], ['3 days', local(12, 27, 14, 30)], ['3 jours', local(12, 27, 14, 30)],
    ['1 week', local(12, 31, 14, 30)], ['2 semaines', local(1, 7, 14, 30, 2027)], ['2h', local(12, 24, 16, 30)],
    ['45', local(12, 24, 15, 15)], ['1h30', local(12, 24, 16)], ['3 days 9:00', local(12, 27, 9)],
  ])
})

test('real days count from today and keep the event’s time', () => {
  check(timed, [
    ['tomorrow', local(12, 23, 14, 30)], ['demain 9h', local(12, 23, 9)], ['fri 9', local(12, 25, 9)], ['ven', local(12, 25, 14, 30)],
    ['28/12', local(12, 28, 14, 30)], ['5 jan 10:00', local(1, 5, 10, 0, 2027)], ['in 3 days', local(12, 25, 14, 30)],
    ['dans 3 jours', local(12, 25, 14, 30)], ['next week', local(12, 29, 14, 30)], ['semaine prochaine', local(12, 29, 14, 30)],
    ['in 2 hours', local(12, 22, 17)], ['today 18:00', local(12, 22, 18)], ['après-demain 8h', local(12, 24, 8)],
  ])
})

test('a time alone: the same day', () => {
  check(timed, [['18:30', local(12, 24, 18, 30)], ['at 9', local(12, 24, 9)], ['18h', local(12, 24, 18)]])
})

test('refused', () => {
  check(timed, [
    ['blah', 'unknown'], ['fri 99', 'unknown'], ['31/02', 'impossible'], ['today 9:00', 'impossible'], ['2 years', 'unknown'],
    ['400 days', 'impossible'], ['thu', 'same'], ['24/12', 'same'], ['14:30', 'same'],
  ])
})

test('an all-day event: days only, today included', () => {
  check(allDay, [
    ['3 days', local(12, 27)], ['fri', local(12, 25)], ['today', local(12, 22)], ['aujourd’hui', local(12, 22)], ['demain', local(12, 23)],
    ['1 week', local(12, 31)], ['24/12', 'same'], ['fri 9', 'no-time'], ['18:30', 'no-time'], ['3h', 'no-time'],
  ])
})

test('an event already over', () => {
  const over = { start: local(12, 21, 10), allDay: false }
  check(over, [['1 day', 'impossible'], ['2 days', local(12, 23, 10)], ['fri', local(12, 25, 10)]])
  expect(canMoveTo(daysAfter(over.start, 1), over, now)).toBe(false)
  expect(canMoveTo(daysAfter(over.start, 3), over, now)).toBe(true)
  expect(canMoveTo(local(12, 22), { ...allDay }, now)).toBe(true)
  expect(canMoveTo(local(12, 21), { ...allDay }, now)).toBe(false)
})

test('the clock time stays across a clock change', () => {
  const before = { start: local(3, 27, 9, 0, 2027), allDay: false } // clocks change on the 28th in Europe
  expect(readMove('3 days', before, now)).toEqual({ start: local(3, 30, 9, 0, 2027) })
})

test('dragged to another day: the same time there, also across a clock change', () => {
  expect(onDay(timed.start, local(12, 30))).toBe(local(12, 30, 14, 30))
  expect(onDay(timed.start, local(4, 2, 0, 0, 2027))).toBe(local(4, 2, 14, 30, 2027))
  expect(onDay(allDay.start, local(12, 30))).toBe(local(12, 30))
  // Today: only while its time is still to come
  expect(canMoveTo(onDay(timed.start, local(12, 22)), timed, now)).toBe(false)
  expect(canMoveTo(onDay(local(12, 24, 20), local(12, 22)), timed, now)).toBe(true)
  expect(canMoveTo(onDay(allDay.start, local(12, 22)), allDay, now)).toBe(true)
  expect(canMoveTo(onDay(allDay.start, local(12, 21)), allDay, now)).toBe(false)
})
