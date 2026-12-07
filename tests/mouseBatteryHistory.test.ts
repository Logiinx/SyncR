import { describe, expect, test, vi } from 'vitest'

// The mouse battery's history (mouseBatteryHistory.ts): which readings are kept, charge cycles,
// the jump after unplugging, drain per day, time left and the corrected percent while charging.

vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))

import {
  addReading,
  chargingSince,
  correctedPercent,
  daysLeft,
  drainedFast,
  drainRate,
  jump,
  lastCharged,
  perDay,
  type History,
} from '../src/mouseBatteryHistory'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const empty = (): History => ({ readings: [], cycles: [] })

// Feeds readings, one per minute check
function feed(history: History, list: [at: number, percent: number, charging?: boolean][]) {
  for (const [at, percent, charging = false] of list) history = addReading(history, { at, percent, charging, mv: 3800 })
  return history
}

describe('readings kept', () => {
  test('a change is kept, the same value only every 10 minutes', () => {
    let h = feed(empty(), [[0, 50]])
    for (let m = 1; m <= 25; m++) h = feed(h, [[m * MIN, 50]])
    expect(h.readings.map((r) => r.at / MIN)).toEqual([0, 10, 20])
    h = feed(h, [[26 * MIN, 49]])
    expect(h.readings).toHaveLength(4)
  })

  test('the same check twice is ignored', () => {
    const h = feed(empty(), [[5, 50]])
    expect(addReading(h, { at: 5, percent: 40, charging: false, mv: 0 })).toBe(h)
  })

  test('readings older than 30 days go, cycles stay', () => {
    let h = feed(empty(), [[0, 90, true], [MIN, 80]])
    h = feed(h, [[31 * DAY, 20]])
    expect(h.readings.map((r) => r.percent)).toEqual([20])
    expect(h.cycles).toHaveLength(1)
  })
})

describe('cycles', () => {
  test('no cycle until an unplug is seen', () => {
    const h = feed(empty(), [[0, 60], [HOUR, 59], [10 * HOUR, 55]])
    expect(h.cycles).toEqual([])
    expect(lastCharged(h)).toBeNull()
  })

  test('the jump counts from the reading an hour after unplugging', () => {
    const h = feed(empty(), [
      [0, 95, true],
      [MIN, 88], // right after unplugging
      [30 * MIN, 86],
      [61 * MIN, 84], // an hour later: the start
      [DAY + 61 * MIN, 78],
    ])
    const [cycle] = h.cycles
    expect(cycle.unplugged).toBe(MIN)
    expect(lastCharged(h)).toBe(MIN)
    expect(cycle.settled).toBe(true)
    expect(jump(cycle)).toBe(11)
    expect(perDay(cycle)).toBeCloseTo(6)
  })

  test('mouse asleep past 3 hours after unplugging: the first reading is the start', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [5 * HOUR, 80]])
    expect(h.cycles[0].settled).toBe(true)
    expect(h.cycles[0].startPercent).toBe(88)
    expect(jump(h.cycles[0])).toBe(7)
  })

  test('plugging in ends the cycle, unplugging starts the next', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [2 * DAY, 70], [2 * DAY + MIN, 80, true], [3 * DAY, 96, true], [3 * DAY + MIN, 85]])
    expect(h.cycles.map((c) => c.done)).toEqual([true, false])
    expect(h.cycles[0].endPercent).toBe(70)
    expect(h.cycles[1].lastCharging).toBe(96)
  })
})

describe('numbers shown', () => {
  test('too short to say: under 6 h or under 2 points', () => {
    let h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [5 * HOUR, 83]])
    expect(drainRate(h)).toBeNull()
    expect(daysLeft(h)).toBeNull()
    h = feed(h, [[8 * HOUR, 84]])
    expect(drainRate(h)).toBeNull() // 6 h but 1 point
  })

  test('time left from the running cycle', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [DAY + 61 * MIN, 79]])
    expect(drainRate(h)).toBeCloseTo(6)
    expect(daysLeft(h)).toBeCloseTo(79 / 6)
  })

  test('a fresh cycle uses the last cycles until it says enough', () => {
    const h = feed(empty(), [
      [0, 95, true], [MIN, 90], [61 * MIN, 90], [DAY + 61 * MIN, 80], // 10 a day
      [2 * DAY, 90, true], [2 * DAY + MIN, 85], [2 * DAY + 61 * MIN, 84], [3 * DAY + 61 * MIN, 80], // 4 a day
      [4 * DAY, 90, true], [4 * DAY + MIN, 85], // fresh
    ])
    expect(drainRate(h)).toBeCloseTo(7)
  })

  test('charging: no time left', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [DAY + 61 * MIN, 79], [DAY + 2 * HOUR, 85, true]])
    expect(daysLeft(h)).toBeNull()
  })

  test('corrected percent: from 2 known jumps, the last 3 averaged', () => {
    const cycle = (at: number, high: number, low: number): [number, number, boolean?][] => [
      [at, high, true], [at + MIN, low + 2], [at + 61 * MIN, low], [at + DAY, low - 5],
    ]
    let h = feed(empty(), cycle(0, 95, 85)) // jump 10
    expect(correctedPercent(h, 80)).toBeNull()
    h = feed(h, cycle(2 * DAY, 95, 81)) // 14
    expect(correctedPercent(h, 80)).toBe(68)
    h = feed(h, [...cycle(4 * DAY, 95, 83), ...cycle(6 * DAY, 95, 83)]) // 12, 12: last 3 = 14, 12, 12
    expect(correctedPercent(h, 80)).toBe(Math.round(80 - 38 / 3))
    expect(correctedPercent(h, 5)).toBe(0)
  })
})

describe('pop-up details', () => {
  test('charging since: the first reading of the current charge', () => {
    const h = feed(empty(), [[0, 50, true], [HOUR, 60], [2 * HOUR, 59], [3 * HOUR, 70, true], [4 * HOUR, 80, true]])
    expect(chargingSince(h)).toBe(3 * HOUR)
    expect(chargingSince(feed(h, [[5 * HOUR, 70]]))).toBeNull()
    expect(chargingSince(empty())).toBeNull()
  })

  test('drained fast: 1.5 × the middle of 3 known others', () => {
    // Each cycle: unplugged, settled an hour later, then `drop` points over a day
    const cycle = (at: number, drop: number): [number, number, boolean?][] => [
      [at, 100, true], [at + MIN, 90], [at + 61 * MIN, 90], [at + DAY + 61 * MIN, 90 - drop],
    ]
    const h = feed(empty(), [...cycle(0, 6), ...cycle(2 * DAY, 7), ...cycle(4 * DAY, 6), ...cycle(6 * DAY, 11), [8 * DAY, 100, true]])
    const fast = h.cycles.map((c) => drainedFast(c, h.cycles))
    expect(fast).toEqual([false, false, false, true]) // 11 > 1.5 × 6
    expect(drainedFast(h.cycles[3], h.cycles.slice(1))).toBe(false) // only 2 others known
  })
})
