import { expect, it, vi } from 'vitest'

// A reply sent from the PC and the phone's copy of it (phoneNotices.ts)

vi.mock('../src/i18n', () => ({ t: (text: string) => text, plural: (_: number, text: string) => text, locale: () => 'en' }))
vi.stubGlobal('window', new EventTarget())
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })

const { sameReply } = await import('../src/phoneNotices')

it('knows a reply that comes back', () => {
  expect(sameReply('ok', ' ok\n')).toBe(true)
  expect(sameReply('ok', 'ok then')).toBe(false)
})

it('knows a long one that comes back cut', () => {
  const long = 'a word '.repeat(300)
  expect(sameReply(`${long.slice(0, 1000)}…`, long)).toBe(true)
  expect(sameReply(`${long.slice(0, 1000)}…`, `other ${long}`)).toBe(false)
  expect(sameReply('ok…', 'okay')).toBe(false) // a short one is never cut
})
