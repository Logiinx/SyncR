import { expect, test, vi } from 'vitest'

// Search results of several Gmail accounts in one list (mailSearch.ts)
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/gmail', () => ({}))
vi.mock('../src/mailAlerts', () => ({}))
const { mergeFound } = await import('../src/mailSearch')

const rows = (...dates: number[]) => dates.map((date) => ({ key: String(date), date })) as Parameters<typeof mergeFound>[0][number]['rows']
const dates = (found: Parameters<typeof mergeFound>[0]) => mergeFound(found).map((row) => row.date)

test('one list, newest first', () => {
  expect(dates([{ rows: rows(9, 5, 1) }, { rows: rows(8, 2) }])).toEqual([9, 8, 5, 2, 1])
  expect(dates([{ rows: [] }, { rows: rows(3) }])).toEqual([3])
  expect(dates([])).toEqual([])
})

test('older mails wait while another account may still have some between them', () => {
  const busy = { rows: rows(9, 8, 7), next: 'page 2' }
  const quiet = { rows: rows(10, 6, 1) }
  expect(dates([busy, quiet])).toEqual([10, 9, 8, 7])
  // Its next page: only added at the end of what showed
  expect(dates([{ rows: rows(9, 8, 7, 5, 4) }, quiet])).toEqual([10, 9, 8, 7, 6, 5, 4, 1])
})
