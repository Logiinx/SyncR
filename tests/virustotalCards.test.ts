import { expect, test, vi } from 'vitest'

// i18n (behind virustotalAnswer.ts) needs a page
vi.mock('../src/i18n', () => ({ t: (key: string) => key }))
vi.mock('../src/platform', () => ({ isPcApp: () => false }))

const { virusTotalFadeCards, virusTotalFadeKey, virusTotalIdOf } = await import('../src/virustotalCards')
type View = Parameters<typeof virusTotalFadeCards>[0][number]['view']

const result = (found: number, total: number): View => ({ at: 'answer', answer: { kind: 'known', found, total, checked: null, names: [], threat: { category: null, family: null } } })
const stays = (view: View) => virusTotalFadeCards([{ id: 7, name: 'a.exe', at: 1, view }])[0].opened

test('only good news and an upload fade by themselves', () => {
  expect(stays(result(0, 70))).toBe(false)
  expect(stays({ at: 'uploading', part: 0.5 })).toBe(false)
  expect(stays(result(1, 70))).toBe(true)
  expect(stays(result(0, 0))).toBe(true) // no antivirus answered
  expect(stays({ at: 'problem', problem: { why: 'slow', detail: '' } })).toBe(true)
})

test('its number comes back from its key', () => {
  expect(virusTotalIdOf(virusTotalFadeKey(7))).toBe(7)
  expect(virusTotalIdOf('mail:7')).toBe(null)
})
