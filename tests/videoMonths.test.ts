import { describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'

// To watch's months (videoMonths.ts): which heading a video goes under, and their order

vi.mock('../src/i18n', () => ({ t: (text: string) => text, locale: () => 'en' }))

const { byMonth, EARLIER, monthKey } = await import('../src/videoMonths')

const NOW = new Date(2026, 11, 8, 12).getTime() // 8 December 2026
const at = (year: number, month: number, day = 15) => new Date(year, month - 1, day, 12).getTime()

describe('monthKey', () => {
  test('the last 12 months have their own key, older ones are Earlier', () => {
    expect(monthKey(at(2026, 12, 1), NOW)).toBe('2026-12')
    expect(monthKey(at(2026, 1), NOW)).toBe('2026-01')
    expect(monthKey(at(2025, 12, 31), NOW)).toBe(EARLIER) // 12 months back
    expect(monthKey(at(2026, 1, 1), NOW)).toBe('2026-01') // 11 months back
    expect(monthKey(at(2019, 6), NOW)).toBe(EARLIER)
  })
})

describe('byMonth', () => {
  test('newest month first, Earlier last, newest video first in each, nothing lost', () => {
    const time = fc.integer({ min: at(2018, 1), max: NOW })
    fc.assert(
      fc.property(fc.array(time, { maxLength: 40 }), (times) => {
        const videos = times.map((addedAt, id) => ({ id, addedAt }))
        const months = byMonth(videos, NOW)
        expect(months.flatMap((month) => month.videos).length).toBe(videos.length)
        const keys = months.map((month) => month.key)
        expect(new Set(keys).size).toBe(keys.length)
        const dated = keys.filter((key) => key !== EARLIER)
        expect(dated).toEqual([...dated].sort().reverse())
        if (keys.includes(EARLIER)) expect(keys.at(-1)).toBe(EARLIER)
        for (const month of months) {
          for (const video of month.videos) expect(monthKey(video.addedAt, NOW)).toBe(month.key)
          const order = month.videos.map((video) => video.addedAt)
          expect(order).toEqual([...order].sort((a, b) => b - a))
        }
      }),
    )
  })
})
