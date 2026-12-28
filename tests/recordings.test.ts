import { expect, test, vi } from 'vitest'

// Settings → Performance overlay → Saved: which games its list shows, with what name (recordings.ts)

vi.mock('../src/invoke', () => ({ invoke: async () => null }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/shortcuts', () => ({}))
vi.mock('../src/appearance', () => ({}))
vi.stubGlobal('localStorage', { getItem: () => null })

const { recordedGames } = await import('../src/recordings')

const saved = [{ name: 'larp', sessions: 41, bytes: 100 }, { name: 'Loud.EXE', sessions: 2, bytes: 50 }]
const never = (exe: string, name = exe) => ({ exe, name, icons: { 20: 'added' } })
const shown = (...args: Parameters<typeof recordedGames>) => recordedGames(...args).map((game) => [game.exe, game.name, !!game.saved, game.never])

test('the saved ones first, then those never recorded without a file', () => {
  expect(shown(saved, [], [])).toEqual([['larp.exe', 'larp', true, false], ['Loud.EXE', 'Loud', true, false]])
  expect(shown(saved, [never('LARP.exe', 'Larp!'), never('new.exe', 'New')], [])).toEqual([
    ['larp.exe', 'Larp!', true, true],
    ['Loud.EXE', 'Loud', true, false],
    ['new.exe', 'New', false, true],
  ])
})

test('the coach’s name and icon win, else the added ones', () => {
  const coach = [{ exe: 'Larp.exe', name: 'LARP: the game', icons: { 20: 'coach' } }, { exe: 'new.exe' }]
  const [larp, , added] = recordedGames(saved, [never('larp.exe'), never('new.exe', 'New')], coach)
  expect([larp.name, larp.icons]).toEqual(['LARP: the game', { 20: 'coach' }])
  expect([added.name, added.icons]).toEqual(['New', { 20: 'added' }])
})

test('one recorded again with nothing saved stays while asked to, once', () => {
  expect(shown([], [], [], [never('new.exe', 'New')])).toEqual([['new.exe', 'New', false, false]])
  expect(shown([], [never('new.exe', 'New')], [], [never('NEW.exe', 'New')])).toEqual([['new.exe', 'New', false, true]])
})
