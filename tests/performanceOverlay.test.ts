import { expect, test, vi } from 'vitest'

// The performance overlay's settings (performanceOverlay.ts): the switches of before become the
// two lists of ticked readings, and nothing Windows' side doesn't know is sent to it

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: (n: number, digits: number) => n.toFixed(digits), percentText: (n: number) => `${n}%`, subscribe: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => false }))
vi.mock('../src/db', () => ({ db: {}, changed: () => {} }))
vi.mock('../src/adminHelper', () => ({ setUpHelper: async () => {} }))
vi.mock('../src/appearance', () => ({}))
vi.mock('../src/coach', () => ({ coachGames: () => [{ exe: 'larp.exe', name: 'larp' }, { exe: 'Other.exe' }], gameName: (game: { exe: string; name?: string }) => game.name ?? game.exe }))
vi.mock('../src/appIcons', () => ({ validIcons: (icons: unknown) => icons ?? {} }))
vi.mock('../src/hardware', () => ({ storedHardware: () => ({ fahrenheit: false }), onHardwareChange: () => {} }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { READINGS, leaveOut, playedToLeaveOut, recordAgain, savedOverlay, tickReading } = await import('../src/performanceOverlay')

const lists = (saved: object) => {
  const { line, unfolded } = savedOverlay(saved)
  return { line, unfolded }
}

test('at first: the real frames and what limits them on the line, everything unfolded', () => {
  expect(lists({})).toEqual({ line: ['real', 'limitedBy'], unfolded: READINGS })
  expect(savedOverlay({}).size).toBe(125)
})

test('settings made before are carried over', () => {
  expect(lists({ real: false })).toEqual({ line: [], unfolded: ['low1', 'low01', 'time', 'graph'] })
  // Unfolded only, as the line wasn't detailed
  expect(lists({ hardware: true, dlssPreset: true }).line).toEqual(['real'])
  expect(lists({ hardware: true, dlssPreset: true }).unfolded).toEqual(READINGS.filter((reading) => reading !== 'dlssVersion' && reading !== 'limitedBy'))
  // The detailed line had no loads
  const all = { real: true, detailed: true, hardware: true, dlssVersion: true, dlssPreset: true }
  expect(lists(all)).toEqual({ line: ['real', 'low1', 'low01', 'time', 'dlssVersion', 'dlssPreset', 'cpuTemp', 'gpuTemp', 'gpuMemUsed'], unfolded: READINGS.filter((reading) => reading !== 'limitedBy') }) // newer than the switches
  // The old switches go, the rest stays
  const now = savedOverlay({ ...all, size: 200 })
  expect(now.size).toBe(200)
  expect(Object.keys(now)).not.toContain('detailed')
  expect(savedOverlay(now)).toEqual(now)
})

test('the lists win over old switches, without what is unknown', () => {
  expect(lists({ line: [], unfolded: ['later', 'time', 'real'], detailed: true } as object)).toEqual({ line: [], unfolded: ['real', 'time'] })
  expect(lists({ line: ['graph', 'time'], unfolded: 'broken' } as object)).toEqual({ line: ['time'], unfolded: READINGS })
})

test('ticking changes one list only', () => {
  tickReading('line', 'gpuMemUsed', true)
  tickReading('line', 'gpuMemUsed', true)
  tickReading('unfolded', 'low1', false)
  const { line, unfolded } = JSON.parse(stored.get('syncr.performanceOverlay')!)
  expect(line).toEqual(['real', 'limitedBy', 'gpuMemUsed'])
  expect(unfolded).toEqual(READINGS.filter((reading) => reading !== 'low1'))
})

test('games never recorded: added once, offered again once removed, broken ones dropped', () => {
  const saved = () => JSON.parse(stored.get('syncr.performanceOverlay')!).neverRecord.map((game: { exe: string }) => game.exe)
  const larp = { exe: 'LARP.exe', name: 'larp', title: '', background: false, icons: {} }
  expect(playedToLeaveOut().map((game) => game.name)).toEqual(['larp', 'Other.exe'])
  leaveOut(larp)
  leaveOut({ ...larp, exe: 'larp.exe' })
  expect(saved()).toEqual(['LARP.exe'])
  expect(playedToLeaveOut().map((game) => game.exe)).toEqual(['Other.exe'])
  recordAgain('larp.exe')
  expect(saved()).toEqual([])
  expect(savedOverlay({ neverRecord: 'broken' } as object).neverRecord).toEqual([])
  expect(savedOverlay({ neverRecord: [null, { exe: 'a.exe' }, { name: 'no file' }] } as object).neverRecord).toEqual([{ exe: 'a.exe', name: 'a.exe', icons: {} }])
})
