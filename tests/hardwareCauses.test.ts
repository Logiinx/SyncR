import { expect, test, vi } from 'vitest'
import type { AppMinute } from '../src/hardwareApps'
import type { Row } from '../src/hardwareHistory'

// The hardware graph's jumps and what caused them (hardwareCauses.ts), on made-up days.

vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
const { findJumps } = await import('../src/hardwareCauses')

const START = 30_000_000
const OLD = START - 5000 // opened long ago
interface Work { file: string; from: number; to: number; cpu: number; gpu?: number; opens?: boolean; closes?: boolean }

let seed = 1
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5

// A day like the PC's: loads at once, power with them, temperatures that follow in a few minutes
function day(length: number, work: Work[], { noise = 1, asleep = [0, 0], noApps = false, warmer = Infinity, only = null as number[] | null } = {}) {
  seed = 7
  const rows: Row[] = []
  const apps: AppMinute[] = []
  let [ct, gt, mt] = [48, 40, 46]
  for (let m = 0; m < length; m++) {
    if (m >= asleep[0] && m < asleep[1]) {
      ;[ct, gt, mt] = [35, 30, 32]
      continue
    }
    const now = work.filter((one) => m >= one.from && m < one.to)
    const c = 4 + now.reduce((sum, one) => sum + one.cpu, 0)
    const g = 3 + now.reduce((sum, one) => sum + (one.gpu ?? 0), 0)
    const warm = m >= warmer ? 20 : 0
    ct += (46 + c * 0.44 + g * 0.1 - ct) / 1.8
    gt += (38 + g * 0.33 + warm - gt) / 3
    mt += (44 + g * 0.41 + warm - mt) / 4
    const n = (size: number) => random() * size * noise
    const values = [ct + n(8), gt + n(2), mt + n(2), 28 + c * 0.95 + n(16), 25 + g * 2.6 + n(20), c + n(8), g + n(8)]
    rows.push([START + m, ...values.map((value, i) => (only && !only.includes(i) ? null : value))])
    if (noApps) continue
    apps.push({
      minute: START + m,
      reads: 12,
      apps: Object.fromEntries([...now, { file: 'chrome', cpu: 2 + n(1), gpu: 1, from: 0, opens: false }].map((one) => [one.file, [one.cpu * 12, (one.gpu ?? 0) * 12, one.opens ? START + one.from : OLD]])),
      closed: work.filter((one) => one.closes && one.to === m).map((one) => one.file),
    })
  }
  return { rows, apps }
}
const told = ({ rows, apps }: ReturnType<typeof day>) => findJumps(rows, apps).map((jump) => [jump.minute - START, jump.up ? 'up' : 'down', jump.cause.kind, 'file' in jump.cause ? jump.cause.file : ''])

test('a game opened and closed, a video conversion, a scan by an app always open', () => {
  expect(
    told(day(400, [
      { file: 'game', from: 60, to: 180, cpu: 36, gpu: 90, opens: true, closes: true },
      { file: 'handbrake', from: 220, to: 246, cpu: 86 },
      { file: 'antivirus', from: 300, to: 316, cpu: 29 },
    ])),
  ).toEqual(
    [[60, 'up', 'opened', 'game'], [180, 'down', 'closed', 'game'], [220, 'up', 'busy', 'handbrake'], [246, 'down', 'calm', 'handbrake'], [300, 'up', 'busy', 'antivirus'], [316, 'down', 'calm', 'antivirus']],
  )
})

test('an idle day has no jumps, however noisy', () => {
  for (const noise of [1, 1.5]) expect(told(day(1440, [], { noise }))).toEqual([])
})

test('a restless processor, up and down all day: hardly any', () => {
  const { rows, apps } = day(1440, [])
  const restless = rows.map((row): Row => {
    const burst = random() > 0 ? (random() + 0.5) * 20 : 0
    return [row[0], row[1]! + burst, row[2], row[3], row[4]! + burst * 2, row[5], row[6]! + burst * 2, row[7]]
  })
  expect(findJumps(restless, apps).length).toBeLessThan(10)
})

test('the same with only the temperatures ticked', () => {
  const work = [{ file: 'game', from: 60, to: 180, cpu: 36, gpu: 90, opens: true, closes: true }]
  expect(told(day(300, work, { only: [0, 1] }))).toEqual([[60, 'up', 'opened', 'game'], [180, 'down', 'closed', 'game']])
})

test('one minute is not a jump, a few are', () => {
  expect(told(day(100, [{ file: 'chrome2', from: 50, to: 51, cpu: 40, gpu: 40 }], { noise: 0 }))).toEqual([])
  expect(told(day(100, [{ file: 'chrome2', from: 50, to: 53, cpu: 40, gpu: 40 }], { noise: 0 }))).toEqual([[50, 'up', 'busy', 'chrome2'], [53, 'down', 'calm', 'chrome2']])
})

test('hotter with no app to blame: says so', () => {
  expect(findJumps(...Object.values(day(200, [], { warmer: 100 })) as [Row[], AppMinute[]])[0].cause).toEqual({ kind: 'none', heat: true })
  expect(told(day(200, [], { warmer: 100 }))).toEqual([[101, 'up', 'none', '']]) // a slow rise: where it climbs the fastest
})

test('many apps a little busier: none stands out', () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ file: `app${i}`, from: 100, to: 200, cpu: 12 }))
  expect(told(day(200, many))).toEqual([[100, 'up', 'none', '']])
  const { rows, apps } = day(200, many)
  expect(findJumps(rows, apps)[0].cause).toEqual({ kind: 'none', heat: false })
})

test('waking up: warming by itself is not a jump, an app is', () => {
  expect(told(day(200, [], { asleep: [60, 120] }))).toEqual([])
  expect(told(day(200, [{ file: 'game', from: 124, to: 200, cpu: 36, gpu: 90, opens: true }], { asleep: [60, 120] }))).toEqual([[124, 'up', 'opened', 'game']])
})

test('a whole day is found quickly', () => {
  const busy = day(1440, Array.from({ length: 40 }, (_, i) => ({ file: `app${i}`, from: i * 36, to: i * 36 + 18, cpu: 40, gpu: 40 })))
  const from = performance.now()
  expect(findJumps(busy.rows, busy.apps).length).toBeGreaterThan(70)
  expect(performance.now() - from).toBeLessThan(500)
})

test('never across a hole, and nothing about the time before apps were recorded', () => {
  const work = [{ file: 'game', from: 0, to: 60, cpu: 36, gpu: 90 }]
  expect(told(day(200, work, { asleep: [60, 120] }))).toEqual([])
  const old = day(300, [{ file: 'game', from: 60, to: 180, cpu: 36, gpu: 90 }], { noApps: true })
  expect(told(old)).toEqual([])
  expect(findJumps([], [])).toEqual([])
})

test('one app takes over from another: the new one going up, the old one going down', () => {
  const list = told(day(300, [{ file: 'handbrake', from: 60, to: 150, cpu: 80 }, { file: 'game', from: 150, to: 250, cpu: 30, gpu: 90, opens: true }], { noise: 0.5 }))
  expect(list).toContainEqual([150, 'up', 'opened', 'game'])
  expect(list).toContainEqual([150, 'down', 'calm', 'handbrake'])
})
