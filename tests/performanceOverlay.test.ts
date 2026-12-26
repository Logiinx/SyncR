import { expect, test, vi } from 'vitest'

// The performance overlay's settings (performanceOverlay.ts): the switches of before become the
// two lists of ticked readings, and nothing Windows' side doesn't know is sent to it

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: (n: number, digits: number) => n.toFixed(digits), percentText: (n: number) => `${n}%`, subscribe: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => false }))
vi.mock('../src/db', () => ({ db: {}, changed: () => {} }))
vi.mock('../src/adminHelper', () => ({ setUpHelper: async () => {} }))
vi.mock('../src/openApps', () => ({}))
vi.mock('../src/coach', () => ({}))
vi.mock('../src/appIcons', () => ({}))
vi.mock('../src/hardware', () => ({ storedHardware: () => ({ fahrenheit: false }), onHardwareChange: () => {} }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }))
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) })

const { READINGS, savedOverlay, tickReading } = await import('../src/performanceOverlay')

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
