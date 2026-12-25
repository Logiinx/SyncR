import { beforeEach, expect, test, vi } from 'vitest'

// The admin helper stops or is out of date (hardware.ts): after 10 s the widget says so in the CPU
// temperature's place (or the power's), once, and the line can be clicked.

type Row = { label: string; value: string; heat: number; fix: boolean; temperature: boolean }
const sent: ({ groups: { icon: string; rows: Row[] }[] } | null)[] = []
const heard: Record<string, (event: { payload: unknown }) => void> = {}

vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/hardwareHistory', () => ({ recordReading: () => {}, saveHistory: () => {} }))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: async (name: string, args: { content: (typeof sent)[number] }) => void (name === 'hardware_widget' && sent.push(args.content)),
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, tell: (event: { payload: unknown }) => void) => {
    heard[name] = tell
    return () => {}
  },
}))
vi.mock('../src/i18n', () => ({ t: (text: string, words: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => words[key]), decimal: String, percentText: (n: number) => `${n}%` }))
vi.mock('../src/animations', () => ({ animationsOn: () => true }))
vi.stubGlobal('window', { addEventListener: () => {} })

const { saveHardware, startHardware, helperGoneSince } = await import('../src/hardware')
startHardware()

// A reading at this second: the CPU's rows in the widget after it
function cpu(second: number, state: string | null, part = {}) {
  const none = { cpuName: null, gpuName: null, cpuLoad: 12, cpuClock: null, cpuTemp: null, cpuPower: null, gpuTemp: 46, gpuMemTemp: null, gpuLoad: null, gpuPower: null, gpuClock: null, gpuMemClock: null, gpuMemUsed: null, gpuMemTotal: null, gpuFan: null, gpuFanRpm: null, ramUsed: null, ramTotal: null }
  heard.hardware({ payload: { ...none, ...part, cpuTempState: state, at: second * 1000, sensors: [] } })
  return sent[sent.length - 1]?.groups.find((group) => group.icon === 'cpu')?.rows.map((row) => `${row.label}: ${row.value}${row.fix ? ' (fix)' : ''}`) ?? []
}

beforeEach(() => {
  saveHardware({ on: true, shown: ['cpuTemp', 'cpuLoad'] })
  cpu(0, 'ok', { cpuTemp: 52 })
})

test('says it after 10 s, and the number is back at once', () => {
  expect(cpu(1, 'notRunning')).toEqual(['Load: 12%'])
  expect(cpu(10, 'notRunning')).toEqual(['Load: 12%'])
  expect(cpu(11, 'notRunning')).toEqual(['Temperature: helper stopped (fix)', 'Load: 12%'])
  expect(cpu(12, 'outdated')).toEqual(['Temperature: helper outdated (fix)', 'Load: 12%'])
  expect(cpu(13, 'ok', { cpuTemp: 52 })).toEqual(['Temperature: 52 °C', 'Load: 12%'])
  expect(cpu(14, 'notRunning')).toEqual(['Load: 12%']) // counts again from here
})

test('once when both are ticked, on the power when only that one is, nowhere when neither is', () => {
  cpu(1, 'notRunning')
  saveHardware({ shown: ['cpuPower', 'cpuTemp', 'cpuLoad'] })
  expect(cpu(20, 'notRunning')).toEqual(['Temperature: helper stopped (fix)', 'Load: 12%'])
  saveHardware({ shown: ['cpuPower', 'cpuLoad'] })
  expect(cpu(21, 'notRunning')).toEqual(['Load: 12%', 'Power: helper stopped (fix)'])
  saveHardware({ shown: ['cpuLoad'] })
  expect(cpu(22, 'notRunning')).toEqual(['Load: 12%'])
})

test('never when it was not set up, or for one failed reading', () => {
  for (const state of ['noHelper', 'noPawnio', 'unsupported', 'failed', null]) {
    cpu(1, state)
    expect(cpu(60, state)).toEqual(['Load: 12%'])
  }
})

test('a clock set back does not hide it for long', () => {
  expect(helperGoneSince(50_000, { cpuTempState: 'notRunning', at: 20_000 })).toBe(20_000)
})

test('turned off and on again: no old numbers, even from a reading sent just before', () => {
  cpu(1, 'notRunning')
  saveHardware({ on: false })
  heard.hardware({ payload: { cpuTemp: 99, cpuTempState: 'ok', at: 2000, sensors: [] } })
  expect(sent[sent.length - 1]).toBeNull()
  saveHardware({ on: true })
  expect(sent[sent.length - 1]?.groups ?? []).toEqual([])
  expect(cpu(60, 'notRunning')).toEqual(['Load: 12%']) // the 10 s count from here
})
