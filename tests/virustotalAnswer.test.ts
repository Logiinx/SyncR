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
  percentText: (n: number) => `${n}%`,
}))

const { isOld, threatText, verdict, verdictDetail, verdictTitle } = await import('../src/virustotalAnswer')

const now = Math.floor(Date.now() / 1000)
const answer = (found: number, total: number, checked: number | null = now) => ({ kind: 'known' as const, found, total, checked, names: [], threat: { category: null, family: null } })

it('never says "Nothing found" when no antivirus answered', () => {
  expect(verdict(answer(0, 0))).toBe('none')
  expect(verdictTitle(answer(0, 0))).toBe('No result yet')
  expect(verdict(answer(0, 1))).toBe('clean')
  expect(verdict(answer(1, 71))).toBe('bad')
})

it('says how many and when', () => {
  expect(verdictTitle(answer(3, 71))).toBe('3 of 71 found something')
  expect(verdictDetail(answer(3, 71))).toBe('Checked just now')
  expect(verdictDetail(answer(0, 71, now - 2 * 86_400))).toBe('Checked by 71 antivirus programs, 2 days ago')
})

it('leaves the date out when there is none, or it is still to come (a wrong clock)', () => {
  expect(verdictDetail(answer(0, 71, null))).toBe('Checked by 71 antivirus programs')
  expect(verdictDetail(answer(0, 71, now + 3600))).toBe('Checked by 71 antivirus programs')
  expect(verdictDetail(answer(2, 71, null))).toBe(null)
})

it('a result is old after a month', () => {
  expect(isOld(answer(0, 71, now - 29 * 86_400))).toBe(false)
  expect(isOld(answer(0, 71, now - 31 * 86_400))).toBe(true)
  expect(isOld(answer(3, 71, now - 31 * 86_400))).toBe(true)
  expect(isOld(answer(0, 71, null))).toBe(false)
  expect(isOld(answer(0, 0, now - 31 * 86_400))).toBe(false) // no result at all
})

const bad = (names: string[], category: string | null = null, family: string | null = null, found = names.length) => ({
  ...answer(found, 71),
  names: names.map((what, i) => ({ by: ['Bkav', 'Kaspersky', 'Zed', 'Avast', 'AVG'][i], what })),
  threat: { category, family },
})

it('names what was found', () => {
  expect(threatText(bad(['a', 'b'], 'trojan', 'emotet'))).toBe('Trojan · Emotet')
  expect(threatText(bad(['a'], 'trojan'))).toBe('Trojan')
  expect(threatText(bad(['a'], null, 'emotet'))).toBe('Emotet')
  expect(threatText(bad(['a'], 'rootkit'))).toBe('Rootkit') // not in our list
  expect(threatText(answer(0, 71))).toBe(null)
})

it('says infostealer when several names do', () => {
  expect(threatText(bad(['Trojan-PSW.Win32.RedLine', 'PWS:Win32/X', 'Infostealer.Gen'], 'trojan', 'redline', 43))).toBe('Infostealer · Redline')
  expect(threatText(bad(['PWS:Win32/X', 'Infostealer.Gen'], 'trojan', 'redline', 43))).toBe('Trojan · Redline')
  expect(threatText(bad(['a', 'b', 'c', 'Win32:PWSX-gen [Trj]', 'Win32:PWSX-gen [Trj]'], 'trojan', null, 5))).toBe('Trojan')
  expect(threatText(bad(['Stealer', 'Stealer', 'Stealer'], 'ransomware'))).toBe('Ransomware')
})

it('without a summary, gives one antivirus’s name', () => {
  expect(threatText(bad(['W32.AI', 'HEUR:X']))).toBe('HEUR:X (Kaspersky)')
  expect(threatText(bad(['W32.AI', '']))).toBe('W32.AI (Bkav)')
  expect(threatText(bad(['', '']))).toBe(null)
})
