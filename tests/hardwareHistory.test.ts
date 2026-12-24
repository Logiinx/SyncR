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
const none = { cpuTemp: null, gpuTemp: null, gpuMemTemp: null, cpuPower: null, gpuPower: null, cpuLoad: null, gpuLoad: null }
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
  expect(saved(1)).toEqual([[0, 71.3, null, null, null, 250, null, null], [1, 50, null, null, null, 90, null, null]])
})

test('leaves out readings not ticked, and minutes with nothing', () => {
  history.recordReading({ ...none, cpuTemp: 60, gpuTemp: 40, at: at(0) }, ['cpuTemp'])
  history.recordReading({ ...none, gpuTemp: 40, at: at(1) }, ['cpuTemp'])
  history.recordReading({ ...none, cpuTemp: 60, at: at(2) }, [])
  expect(saved(2)).toEqual([[0, 60, null, null, null, null, null, null]])
})

test('a reading that fails once keeps the minute’s value; one ticked mid-minute is added', () => {
  history.recordReading({ ...none, cpuTemp: 60, at: at(0) }, ['cpuTemp'])
  history.recordReading({ ...none, gpuPower: 100, at: at(0, 5) }, both)
  expect(saved(0)).toEqual([[0, 60, null, null, null, 100, null, null]])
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
  expect(saved(300)).toEqual([[0, 60, null, null, null, null, null, null], [300, 50, null, null, null, null, null, null]])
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

test('rows from before the loads were recorded still work', () => {
  store.set(history.HISTORY_KEY, JSON.stringify([[START, 60, null, null, null, 100]]))
  history.recordReading({ ...none, cpuTemp: 50, cpuLoad: 30, at: at(0, 40) }, ['cpuTemp', 'cpuLoad'])
  expect(saved(0)).toEqual([[0, 60, null, null, null, 100, 30, null]])
  expect(history.highest(history.loadHistory(at(0)), 'gpuLoad')).toBeNull()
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

test('adding a reading leaves the rows it was given alone', () => {
  const before = history.addReading([], { ...none, cpuTemp: 60, at: at(0) }, both)
  const after = history.addReading(before, { ...none, cpuTemp: 70, at: at(0, 30) }, both)
  expect(before[0][1]).toBe(60)
  expect(after[0][1]).toBe(70)
  expect(history.addReading(after, { ...none, at: at(1) }, both)).toBe(after) // nothing read: the same list
})

test('the graph: the highest of each 5 minutes, holes stay holes', () => {
  // START is a multiple of 5, so minutes 0-4 are one slice
  const rows = [[0, 50], [2, 80], [4, 60], [15, 40]].map(([m, n]) => [START + m, n, null, null, null, null, null, null]) as Parameters<typeof history.slices>[0]
  const cut = history.slices(rows, 'cpuTemp', at(17), history.SPANS.day)
  expect(cut).toHaveLength(288)
  expect(cut.slice(-4)).toEqual([80, null, null, 40])
  expect(cut.slice(0, -4).every((n) => n === null)).toBe(true)
  expect(history.slices(rows, 'gpuTemp', at(17), history.SPANS.day).every((n) => n === null)).toBe(true)
  expect(history.sliceTime(287, at(17), history.SPANS.day)).toBe(at(15))
  expect(history.sliceTime(284, at(17), history.SPANS.day)).toBe(at(0))
  // A day later the first ones left on the left
  expect(history.slices(rows, 'cpuTemp', at(24 * 60 + 5), history.SPANS.day).filter((n) => n !== null)).toEqual([40])
})

test('the graph’s last hour: one slice a minute', () => {
  const { hour, day } = history.SPANS
  const rows = [[0, 50], [1, 80], [58, 60], [60, 40]].map(([m, n]) => [START + m, n, null, null, null, null, null, null]) as Parameters<typeof history.slices>[0]
  const cut = history.slices(rows, 'cpuTemp', at(60, 30), hour)
  expect(cut).toHaveLength(60)
  expect([cut[0], cut[57], cut[58], cut[59]]).toEqual([80, 60, null, 40]) // minute 0 is over an hour ago
  expect(history.sliceTime(59, at(60, 30), hour)).toBe(at(60))
  expect(history.sliceTime(0, at(60, 30), hour)).toBe(at(1))
  // A moment's slice, and back; before the first one: under 0
  for (const span of [hour, day]) for (const i of [0, 7, span.count - 1]) expect(history.sliceAt(history.sliceTime(i, at(63), span), at(63), span)).toBe(i)
  expect(history.sliceAt(at(0), at(60), hour)).toBe(-1)
})

test('the peak since a moment', () => {
  const rows = [[0, 90], [30, 70], [40, 60]].map(([m, n]) => [START + m, n, null, null, null, null, null, null]) as Parameters<typeof history.highest>[0]
  expect(history.highest(rows, 'cpuTemp', at(1))).toEqual({ value: 70, at: at(30) })
  expect(history.highest(rows, 'cpuTemp', at(30))).toEqual({ value: 70, at: at(30) })
  expect(history.highest(rows, 'cpuTemp', at(41))).toBeNull()
})

test('the peak: the highest, the first time it got there', () => {
  const rows = [[0, 50], [2, 80], [4, 80]].map(([m, n]) => [START + m, n, null, null, null, null, null, null]) as Parameters<typeof history.highest>[0]
  expect(history.highest(rows, 'cpuTemp')).toEqual({ value: 80, at: at(2) })
  expect(history.highest(rows, 'gpuPower')).toBeNull()
})

test('the lines of the graph fall on round numbers', () => {
  expect(history.scale([38, 82], [20], false)).toEqual({ low: 20, high: 100, step: 20 })
  expect(history.scale([40, 40], [20], false)).toEqual({ low: 40, high: 60, step: 20 }) // one flat value
  expect(history.scale([28, 78], [20, 50, 100, 200], true)).toEqual({ low: 0, high: 80, step: 20 })
  expect(history.scale([28, 268], [20, 50, 100, 200], true)).toEqual({ low: 0, high: 300, step: 100 })
  expect(history.scale([0, 0], [20, 50, 100, 200], true)).toEqual({ low: 0, high: 20, step: 20 })
  expect(history.scale([0, 1400], [20, 50, 100, 200], true)).toEqual({ low: 0, high: 1400, step: 200 })
})
