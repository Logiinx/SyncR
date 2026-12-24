import { expect, test, vi } from 'vitest'
import type { AppMinute } from '../src/hardwareApps'
import type { Jump } from '../src/hardwareCauses'

// What the hardware graph says about a moment, and its arrows (hardwareStory.ts).

vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/i18n', () => ({
  t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]),
  capitalize: (text: string) => text.charAt(0).toUpperCase() + text.slice(1),
}))
const { busiest, marksOf, storyOf, withAnswer } = await import('../src/hardwareStory')

const minute = (at: number, apps: Record<string, [number, number]>, reads = 2): AppMinute => ({
  minute: at,
  reads,
  apps: Object.fromEntries(Object.entries(apps).map(([file, [cpu, gpu]]) => [file, [cpu * reads, gpu * reads, 0]])),
  closed: [],
})
const names = { 'game.exe': 'The Game', 'tiworker.exe': 'Windows Modules Installer Worker' }
const jump = (at: number, up: boolean, cause: Jump['cause'], size = 1): Jump => ({ minute: at, up, size, cause })
const plain = { jump: null, recorded: true, now: false }

test('the 3 busiest, the average of their minutes, however many readings each has', () => {
  const minutes = [minute(1, { 'game.exe': [40, 90], 'a.exe': [10, 0] }, 12), minute(2, { 'game.exe': [10, 0], 'b.exe': [30, 0], 'c.exe': [20, 0], 'd.exe': [1, 0] }, 4)]
  const list = busiest({ minutes, names }, 1, 2, 'cpu')
  expect(list.map(({ name, percent }) => [name, percent])).toEqual([['The Game', 32.5], ['A', 7.5], ['B', 7.5]])
  expect(busiest({ minutes, names }, 1, 2, 'gpu').map(({ name }) => name)).toEqual(['The Game'])
  expect(busiest({ minutes, names }, 5, 9, 'cpu')).toEqual([])
})

test('Windows’ programs in plain words, added up, with their real names', () => {
  const minutes = [minute(1, { 'tiworker.exe': [20, 0], 'mousocoreworker.exe': [5, 0] })]
  expect(busiest({ minutes, names }, 1, 1, 'cpu')).toEqual([{ name: 'Windows Update', real: 'Windows Modules Installer Worker (tiworker.exe), mousocoreworker.exe', percent: 25 }])
})

test('a jump tells its cause, with the apps after a rise and before a drop', () => {
  const seen = { minutes: [1, 2, 3, 4, 5, 6].map((at) => minute(at, at < 4 ? { 'idle.exe': [2, 0] } : { 'game.exe': [40, 90] })), names }
  const up = storyOf(seen, 0, 4, { ...plain, jump: jump(4, true, { kind: 'opened', file: 'game.exe' }) })
  expect([up.title, up.note, up.cpu[0].name]).toEqual(['The Game opened', 'Likely cause', 'The Game'])
  const down = storyOf(seen, 4, 4, { ...plain, jump: jump(4, false, { kind: 'calm', file: 'idle.exe' }) })
  expect([down.title, down.cpu[0].name]).toEqual(['Idle calmed down', 'Idle'])
  const note = (up: boolean, heat: boolean) => storyOf(seen, 4, 4, { ...plain, jump: jump(4, up, { kind: 'none', heat }) }).note
  expect([note(true, true), note(false, true), note(true, false)]).toEqual(['Maybe the fans or a warmer room', 'Maybe the fans or a cooler room', 'Maybe several apps at once'])
})

test('no jump: the busiest app, or nothing much, or nothing recorded', () => {
  const seen = { minutes: [minute(1, { 'game.exe': [10, 90] }), minute(2, { 'game.exe': [10, 0] })], names }
  const told = (at: number, more = {}) => storyOf(seen, at, at, { ...plain, ...more })
  expect([told(1).title, told(1).note]).toEqual(['Mostly The Game', 'No big change here'])
  expect(told(1, { now: true }).note).toBe('')
  expect(told(2).title).toBe('Nothing much going on')
  expect(told(9).title).toBe('No app recorded then')
  expect(told(9, { recorded: false }).title).toBe('Nothing recorded then')
  expect(told(9, { now: true }).title).toBe('No app recorded yet')
})

test('an answer replaces the minutes from the one asked for', () => {
  const first = withAnswer(null, { locked: false, since: 0, minutes: [minute(1, {}), minute(2, {}, 1)], names: { a: 'A' } })
  const then = withAnswer(first, { locked: false, since: 2, minutes: [minute(2, {}, 9), minute(3, {})], names: { b: 'B' } })
  expect(then.minutes.map((one) => [one.minute, one.reads])).toEqual([[1, 2], [2, 9], [3, 2]])
  expect(then.names).toEqual({ a: 'A', b: 'B' })
})

test('jumps too close share the arrow of the biggest', () => {
  const at = (x: number, size: number, up = true) => ({ x, jump: jump(x, up, { kind: 'none', heat: false }, size) })
  const marks = marksOf([at(50, 1), at(58, 3, false), at(69, 2), at(75, 1)])
  expect(marks.map((mark) => [mark.x, mark.up, mark.jumps.map((one) => one.minute)])).toEqual([[58, false, [58, 50]], [69, true, [69, 75]]])
})
