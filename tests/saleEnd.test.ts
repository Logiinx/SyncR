import { afterEach, expect, test, vi } from 'vitest'

// The Steam sale's end date beside the discount, and the reviews' three verdicts (prices.ts)

vi.mock('../src/i18n', () => ({
  t: (text: string, values?: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, name) => values?.[name] ?? ''),
  textKey: (text: string) => text,
  locale: () => 'en-GB',
  currentLanguage: () => 'en',
  capitalize: (text: string) => text,
  plural: (_n: number, _one: string, other: string) => other,
}))
vi.mock('../src/igdb', () => ({}))
vi.mock('../src/db', () => ({}))
vi.mock('../src/saleGuess', () => ({}))

const { reviewsVerdict, saleEndText } = await import('../src/prices')

const onSale = (saleEnd?: number | null, discount = 70) => ({ steamUrl: '', deals: null, steam: { final: 1799, initial: 5999, discount }, saleEnd })
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
afterEach(() => void vi.useRealTimers())

test('days away, tomorrow, the last day with its time, then nothing', () => {
  vi.useFakeTimers()
  const prices = onSale(at(23, 19))
  vi.setSystemTime(at(21, 23, 59))
  expect(saleEndText(prices)).toEqual({ text: 'until 23 Dec', lastDay: false })
  vi.setSystemTime(at(22, 0))
  expect(saleEndText(prices)).toEqual({ text: 'until tomorrow', lastDay: false })
  vi.setSystemTime(at(23, 0))
  expect(saleEndText(prices)).toEqual({ text: 'until 19:00 today', lastDay: true })
  vi.setSystemTime(at(23, 19))
  expect(saleEndText(prices)).toBeNull()
})

test('no date: old Worker, not known, not on sale, not sold', () => {
  const later = Date.now() + 5 * 86_400_000
  expect(saleEndText(onSale(undefined))).toBeNull()
  expect(saleEndText(onSale(null))).toBeNull()
  expect(saleEndText(onSale(later, 0))).toBeNull()
  expect(saleEndText({ ...onSale(later), steam: null })).toBeNull()
})

test("reviews: Steam's limits", () => {
  expect([100, 70, 69, 40, 39, 0].map(reviewsVerdict)).toEqual(['good', 'good', 'mixed', 'mixed', 'bad', 'bad'])
})
