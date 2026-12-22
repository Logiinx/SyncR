import { beforeEach, expect, test, vi } from 'vitest'

const popularUpcoming = vi.fn()
vi.mock('../src/igdb', () => ({ popularUpcoming }))

const OLD = [{ name: 'Old' }]
const NEW = [{ name: 'New' }]
let calendar: typeof import('../src/upcomingGames')

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 22, 10, 0))
  popularUpcoming.mockReset().mockResolvedValueOnce(OLD)
  calendar = await import('../src/upcomingGames')
  await calendar.freshUpcoming()
})

test('a recent list of the same day is not asked again', async () => {
  vi.setSystemTime(new Date(2026, 11, 22, 15, 59))
  expect(await calendar.freshUpcoming()).toBe(OLD)
  expect(popularUpcoming).toHaveBeenCalledTimes(1)
})

test('over 6 hours old: loaded again, the old one there meanwhile', async () => {
  vi.setSystemTime(new Date(2026, 11, 22, 16, 1))
  popularUpcoming.mockResolvedValueOnce(NEW)
  const fresh = calendar.freshUpcoming()
  expect(calendar.lastUpcoming()).toBe(OLD)
  expect(await fresh).toBe(NEW)
  expect(calendar.lastUpcoming()).toBe(NEW)
})

test('past midnight: loaded again even when recent', async () => {
  vi.setSystemTime(new Date(2026, 11, 22, 23, 59))
  popularUpcoming.mockResolvedValue(NEW)
  await calendar.freshUpcoming()
  vi.setSystemTime(new Date(2026, 11, 23, 0, 1))
  await calendar.freshUpcoming()
  expect(popularUpcoming).toHaveBeenCalledTimes(3)
})

test('several calls at once share one load', async () => {
  vi.setSystemTime(new Date(2026, 11, 23, 9, 0))
  popularUpcoming.mockResolvedValue(NEW)
  await Promise.all([calendar.freshUpcoming(), calendar.freshUpcoming()])
  expect(popularUpcoming).toHaveBeenCalledTimes(2)
})

test('a failed or empty load keeps the old list, and the next call tries again', async () => {
  vi.setSystemTime(new Date(2026, 11, 23, 9, 0))
  popularUpcoming.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]).mockResolvedValueOnce(NEW)
  await expect(calendar.freshUpcoming()).rejects.toThrow('offline')
  await expect(calendar.freshUpcoming()).rejects.toThrow()
  expect(calendar.lastUpcoming()).toBe(OLD)
  expect(await calendar.freshUpcoming()).toBe(NEW)
})
