import { expect, it, vi } from 'vitest'

// VirusTotal's answer in words (virustotalAnswer.ts)

const fill = (text: string, values: Record<string, unknown> = {}) => text.split('|')[0].replace(/\{(\w+)\}/g, (_, name) => String(values[name]))
vi.mock('../src/i18n', () => ({
  t: fill,
  plural: (n: number, one: string, other: string, values = {}) => fill(n === 1 ? one : other, { ...values, n }),
  capitalize: (text: string) => text.charAt(0).toUpperCase() + text.slice(1),
  lowerFirst: (text: string) => text.charAt(0).toLowerCase() + text.slice(1),
  currentLanguage: () => 'en',
  locale: () => 'en-GB',
}))

const { verdict, verdictDetail, verdictTitle } = await import('../src/virustotalAnswer')

const now = Math.floor(Date.now() / 1000)
const answer = (found: number, total: number, checked: number | null = now) => ({ kind: 'known' as const, found, total, checked, names: [] })

it('never says "Nothing found" when no antivirus answered', () => {
  expect(verdict(answer(0, 0))).toBe('none')
  expect(verdictTitle(answer(0, 0))).toBe('No result yet')
  expect(verdict(answer(0, 1))).toBe('clean')
  expect(verdict(answer(1, 71))).toBe('bad')
})

it('says how many and when', () => {
  expect(verdictTitle(answer(3, 71))).toBe('3 of 71 found something')
  expect(verdictDetail(answer(3, 71))).toBe('checked just now')
  expect(verdictDetail(answer(0, 71, now - 2 * 86_400))).toBe('checked by 71 antivirus programs, 2 days ago')
})

it('leaves the date out when there is none, or it is still to come (a wrong clock)', () => {
  expect(verdictDetail(answer(0, 71, null))).toBe('checked by 71 antivirus programs')
  expect(verdictDetail(answer(0, 71, now + 3600))).toBe('checked by 71 antivirus programs')
  expect(verdictDetail(answer(2, 71, null))).toBe(null)
})
