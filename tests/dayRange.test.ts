import { beforeEach, expect, test, vi } from 'vitest'

// Stretches of days (dates.ts): a sale's dates (no years) and a stretch of the price chart. What both
// ends share is said once, and French writes "1er".

const env = vi.hoisted(() => ({ language: 'en' }))

vi.mock('../src/i18n', () => ({
  currentLanguage: () => env.language,
  locale: () => (env.language === 'fr' ? 'fr-FR' : 'en-GB'),
  capitalize: (text: string) => text,
  plural: (_n: number, one: string) => one,
  t: (text: string) => text,
}))
vi.useFakeTimers({ now: new Date(2026, 10, 15) })
const { dayMonthRange, dayRange } = await import('../src/dates')

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 12).getTime()

beforeEach(() => {
  env.language = 'en'
})

test('a sale: the month once, no years', () => {
  expect(dayMonthRange(day(2026, 11, 26), day(2026, 11, 30))).toBe('26–30 Nov')
  expect(dayMonthRange(day(2026, 11, 1), day(2026, 11, 8))).toBe('1–8 Nov')
  expect(dayMonthRange(day(2026, 12, 17), day(2027, 1, 4))).toBe('17 Dec – 4 Jan')
  expect(dayMonthRange(day(2026, 11, 5), day(2026, 11, 5))).toBe('5 Nov')
})

test('the first of the month in French, in both', () => {
  env.language = 'fr'
  expect(dayMonthRange(day(2026, 11, 1), day(2026, 11, 8))).toBe('1er–8 nov.')
  expect(dayRange(day(2026, 11, 1), day(2026, 11, 8))).toBe('1er–8 nov.')
  expect(dayMonthRange(day(2026, 12, 17), day(2027, 1, 1))).toBe('17 déc. – 1er janv.')
})

test('the price chart: the year only when it is not this one', () => {
  expect(dayRange(day(2026, 11, 5), day(2026, 11, 18))).toBe('5–18 Nov')
  expect(dayRange(day(2025, 11, 5), day(2025, 11, 18))).toBe('5–18 Nov 2025')
  expect(dayRange(day(2025, 12, 19), day(2026, 1, 2))).toBe('19 Dec 2025 – 2 Jan 2026')
})
