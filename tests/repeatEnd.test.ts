import { expect, test, vi } from 'vitest'
import fc from 'fast-check'

// A repeating event's end (calendarEvents.ts): the rule line SyncR writes, and how a rule read
// back from Google (SyncR's own, or Google Calendar's way of writing it) shows in the window.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/google', () => ({ calendarApi: async () => ({}), calendarErrorPasses: () => false, isConnected: () => false }))
vi.mock('../src/dropbox', () => ({ isConnected: () => false }))

const { ruleLine, seriesRepeat } = await import('../src/calendarEvents')

const pad = (n: number) => String(n).padStart(2, '0')

test('rule lines', () => {
  expect(ruleLine('WEEKLY', { kind: 'never' }, false)).toBe('RRULE:FREQ=WEEKLY')
  expect(ruleLine('DAILY', { kind: 'count', count: 5 }, false)).toBe('RRULE:FREQ=DAILY;COUNT=5')
  expect(ruleLine('YEARLY', { kind: 'until', day: '2027-03-03' }, true)).toBe('RRULE:FREQ=YEARLY;UNTIL=20270303')
  // Timed: the day's last local second, in UTC
  const last = new Date(2027, 2, 3, 23, 59, 59)
  const stamp = `${last.getUTCFullYear()}${pad(last.getUTCMonth() + 1)}${pad(last.getUTCDate())}T${pad(last.getUTCHours())}${pad(last.getUTCMinutes())}${pad(last.getUTCSeconds())}Z`
  expect(ruleLine('MONTHLY', { kind: 'until', day: '2027-03-03' }, false)).toBe(`RRULE:FREQ=MONTHLY;UNTIL=${stamp}`)
})

test('rules read back', () => {
  expect(seriesRepeat(['RRULE:FREQ=WEEKLY'])).toEqual({ repeat: 'WEEKLY', end: { kind: 'never' } })
  expect(seriesRepeat(['RRULE:FREQ=DAILY;COUNT=12'])).toEqual({ repeat: 'DAILY', end: { kind: 'count', count: 12 } })
  // Google Calendar's own way: extra parts, the end in the middle
  expect(seriesRepeat(['RRULE:FREQ=MONTHLY;WKST=MO;UNTIL=20270303;INTERVAL=1;BYMONTHDAY=3'])).toEqual({
    repeat: 'MONTHLY',
    end: { kind: 'until', day: '2027-03-03' },
  })
  // Deleted dates (EXDATE) next to the rule don't matter
  expect(seriesRepeat(['EXDATE;TZID=Europe/Paris:20261210T100000', 'RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=3']).end).toEqual({ kind: 'count', count: 3 })
  // Still custom: every 2 weeks, both ends, no times, an unreadable end
  for (const rule of ['FREQ=WEEKLY;INTERVAL=2;COUNT=3', 'FREQ=DAILY;COUNT=3;UNTIL=20270303', 'FREQ=DAILY;COUNT=0', 'FREQ=DAILY;UNTIL=2027']) {
    expect(seriesRepeat([`RRULE:${rule}`])).toEqual({ repeat: 'custom', end: { kind: 'never' } })
  }
})

test('a last date written by SyncR reads back as the same day (any day, daylight saving changes too)', () => {
  fc.assert(
    fc.property(fc.date({ min: new Date(2020, 0, 1), max: new Date(2045, 11, 31), noInvalidDate: true }), fc.boolean(), (date, allDay) => {
      const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      const read = seriesRepeat([ruleLine('DAILY', { kind: 'until', day }, allDay)])
      expect(read).toEqual({ repeat: 'DAILY', end: { kind: 'until', day } })
    }),
  )
})
