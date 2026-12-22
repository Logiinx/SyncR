import { beforeEach, expect, test, vi } from 'vitest'

// The hardware graph's history (hardwareHistory.ts): the highest of each minute, the last 24 hours,
// kept after a restart.

const store = new Map<string, string>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? JSON.parse(store.get(key)!) : fallback),
  write: (key: string, value: unknown) => store.set(key, JSON.stringify(value)),
}))

const START = 30_000_000 // a minute
const at = (minute: number, second = 0) => (START + minute) * 60_000 + second * 1000
const none = { cpuTemp: null, gpuTemp: null, gpuMemTemp: null, cpuPower: null, gpuPower: null }
const both = ['cpuTemp', 'gpuPower'] as const

async function start() {
  vi.resetModules() // as after a restart: only what was saved is left
  return import('../src/hardwareHistory')
}
let history: Awaited<ReturnType<typeof start>>
beforeEach(async () => {
  store.clear()
  history = await start()
})
const saved = (minute: number) => {
  history.saveHistory()
  return history.loadHistory(at(minute)).map(([m, ...values]) => [m - START, ...values])
}

test('one row a minute, with its highest', () => {
  history.recordReading({ ...none, cpuTemp: 60, gpuPower: 200, at: at(0, 1) }, both)
  history.recordReading({ ...none, cpuTemp: 71.26, gpuPower: 150, at: at(0, 30) }, both)
  history.recordReading({ ...none, cpuTemp: 55, gpuPower: 250, at: at(0, 59) }, both)
  history.recordReading({ ...none, cpuTemp: 50, gpuPower: 90, at: at(1) }, both)
  expect(saved(1)).toEqual([[0, 71.3, null, null, null, 250], [1, 50, null, null, null, 90]])
})

test('leaves out readings not ticked, and minutes with nothing', () => {
  history.recordReading({ ...none, cpuTemp: 60, gpuTemp: 40, at: at(0) }, ['cpuTemp'])
  history.recordReading({ ...none, gpuTemp: 40, at: at(1) }, ['cpuTemp'])
  history.recordReading({ ...none, cpuTemp: 60, at: at(2) }, [])
  expect(saved(2)).toEqual([[0, 60, null, null, null, null]])
})

test('a reading that fails once keeps the minute’s value; one ticked mid-minute is added', () => {
  history.recordReading({ ...none, cpuTemp: 60, at: at(0) }, ['cpuTemp'])
  history.recordReading({ ...none, gpuPower: 100, at: at(0, 5) }, both)
  expect(saved(0)).toEqual([[0, 60, null, null, null, 100]])
})

test('keeps 24 hours', () => {
  for (let m = 0; m <= 1500; m++) history.recordReading({ ...none, cpuTemp: 50, at: at(m) }, both)
  const rows = saved(1500)
  expect([rows.length, rows[0][0], rows[rows.length - 1][0]]).toEqual([1440, 61, 1500])
  expect(history.loadHistory(at(1500 + 1440))).toEqual([]) // a day later: nothing left
})

test('goes on after a restart, in the same minute or after a hole', async () => {
  history.recordReading({ ...none, cpuTemp: 60, at: at(0) }, both)
  history.saveHistory()
  history = await start()
  history.recordReading({ ...none, cpuTemp: 55, at: at(0, 40) }, both)
  history.recordReading({ ...none, cpuTemp: 50, at: at(300) }, both)
  expect(saved(300)).toEqual([[0, 60, null, null, null, null], [300, 50, null, null, null, null]])
})

test('saved by itself every 5 minutes', () => {
  const count = () => JSON.parse(store.get(history.HISTORY_KEY) ?? '[]').length
  history.recordReading({ ...none, cpuTemp: 60, at: at(0) }, both)
  expect(count()).toBe(1)
  for (let m = 1; m < 5; m++) history.recordReading({ ...none, cpuTemp: 60, at: at(m) }, both)
  expect(count()).toBe(1)
  history.recordReading({ ...none, cpuTemp: 60, at: at(5) }, both)
  expect(count()).toBe(6)
})

test('the clock set back: what’s ahead goes', () => {
  for (const m of [0, 1, 2, 60]) history.recordReading({ ...none, cpuTemp: 60, at: at(m) }, both)
  history.recordReading({ ...none, cpuTemp: 50, at: at(2) }, both)
  expect(saved(2).map((row) => row[0])).toEqual([0, 1, 2])
})

test('something broken in the storage is ignored', () => {
  store.set(history.HISTORY_KEY, '{"a":1}')
  expect(history.loadHistory(at(0))).toEqual([])
  store.set(history.HISTORY_KEY, '[null,3,["x"]]')
  expect(history.loadHistory(at(0))).toEqual([])
})
