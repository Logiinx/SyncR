import { describe, expect, test, vi } from 'vitest'

// The mouse battery's history (mouseBatteryHistory.ts): which readings are kept, charge cycles,
// the jump after unplugging, drain per day, time left and the corrected percent while charging.

vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))

import {
  addReading,
  chargingSince,
  correctedNow,
  daysLeft,
  drainedFast,
  drainRate,
  fullAt,
  graphParts,
  jump,
  lastCharged,
  perDay,
  percentScale,
  shownReadings,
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

  test('mouse asleep past 3 hours after unplugging: drain starts there, jump unknown', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [5 * HOUR, 80]])
    expect(h.cycles[0].settled).toBe(true)
    expect(h.cycles[0].startPercent).toBe(80)
    expect(jump(h.cycles[0])).toBeNull()
  })

  test('a late cycle saved before the fix (start left at the unplug) has no jump', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88]])
    expect(jump({ ...h.cycles[0], settled: true })).toBeNull()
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
    expect(correctedNow(h, { percent: 80, charging: true })).toBeNull()
    h = feed(h, cycle(2 * DAY, 95, 81)) // 14
    expect(correctedNow(h, { percent: 80, charging: true })).toBe(68)
    h = feed(h, [...cycle(4 * DAY, 95, 83), ...cycle(6 * DAY, 95, 83)]) // 12, 12: last 3 = 14, 12, 12
    expect(correctedNow(h, { percent: 80, charging: true })).toBe(Math.round(80 - 38 / 3))
    expect(correctedNow(h, { percent: 5, charging: true })).toBe(0)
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

describe('the charger reading high', () => {
  // A cycle whose jump is 10: 95 on the charger, 85 an hour after unplugging
  const known = (at: number): [number, number, boolean?][] => [[at, 95, true], [at + MIN, 87], [at + 61 * MIN, 85], [at + DAY, 30]]

  test('plug-in jump: corrected from the first minute, even with no unplug known', () => {
    let h = feed(empty(), [[0, 40], [MIN, 53, true]])
    expect(correctedNow(h, { percent: 53, charging: true })).toBe(40)
    h = feed(h, [[2 * HOUR, 80, true]])
    expect(correctedNow(h, { percent: 80, charging: true })).toBe(67)
  })

  test('slides from the plug-in jump to the unplug jump as it nears 100', () => {
    let h = feed(empty(), [...known(0), ...known(2 * DAY), [3 * DAY + MIN, 45, true]]) // plug-in jump 15
    expect(correctedNow(h, { percent: 45, charging: true })).toBe(30)
    h = feed(h, [[3 * DAY + HOUR, 100, true]])
    expect(correctedNow(h, { percent: 100, charging: true })).toBe(90)
  })

  test('the hour after unplugging: no higher than the expected jump leaves it', () => {
    const h = feed(empty(), [...known(0), ...known(2 * DAY), [4 * DAY, 95, true], [4 * DAY + MIN, 92]])
    expect(correctedNow(h, { percent: 92, charging: false })).toBe(85)
    expect(correctedNow(h, { percent: 80, charging: false })).toBeNull()
    expect(daysLeft(h)).toBeCloseTo(85 / drainRate(h)!)
    // Settled: the reading again
    expect(correctedNow(feed(h, [[4 * DAY + 61 * MIN, 86]]), { percent: 86, charging: false })).toBeNull()
  })

  test('PC off while it charges on: its jump stays unknown, nothing reads over 100', () => {
    // Two charges seen to the end (no jump), then one left at 95 with the PC off, found full the next day
    const seen = (at: number): [number, number, boolean?][] => [[at, 100, true], [at + MIN, 100], [at + 61 * MIN, 100], [at + DAY, 25]]
    let h = feed(empty(), [...seen(0), ...seen(2 * DAY), [4 * DAY, 25, true], [4 * DAY + 30 * MIN, 95, true], [4 * DAY + 14 * HOUR, 100]])
    expect(correctedNow(h, { percent: 100, charging: false })).toBeNull() // not held down to 95
    h = feed(h, [[4 * DAY + 15 * HOUR, 100], [6 * DAY, 25]])
    expect(jump(h.cycles[2])).toBeNull()
    // Also a charge saved before the fix, without the mark
    const { unseen, ...old } = h.cycles[2]
    expect(unseen).toBe(true)
    expect(jump(old)).toBeNull()
    h = feed({ ...h, cycles: [...h.cycles.slice(0, 2), old] }, [[6 * DAY + MIN, 25, true], [6 * DAY + HOUR, 100, true]])
    expect(correctedNow(h, { percent: 100, charging: true })).toBeNull() // nothing to correct: as read
    expect(Math.max(...shownReadings(h).map((r) => r.percent))).toBe(100)
  })

  test('unplugged lower than last read, but unseen: no jump either', () => {
    const h = feed(empty(), [[0, 60, true], [10 * HOUR, 45], [11 * HOUR + MIN, 45]])
    expect(jump(h.cycles[0])).toBeNull()
  })

  test('the graph: charging readings and the slide after unplugging corrected', () => {
    const h = feed(empty(), [[0, 40], [MIN, 53, true], [HOUR, 95, true], [HOUR + MIN, 90], [2 * HOUR + MIN, 84]])
    const shown = shownReadings(h).map((r) => r.percent)
    expect(shown[0]).toBe(40)
    expect(shown[1]).toBe(40) // 53 minus its plug-in jump
    expect(shown[2]).toBeCloseTo(95 - (13 - 2 * (42 / 47)), 5) // near 100: nearer the unplug jump (11)
    expect(shown.slice(3)).toEqual([84, 84])
    expect(h.readings.map((r) => r.percent)).toEqual([40, 53, 95, 90, 84]) // untouched
  })
})

describe('full around', () => {
  // Charging from 40, 10 points every 10 minutes up to top, from at
  const ramp = (at: number, top: number): [number, number, boolean][] =>
    Array.from({ length: (top - 40) / 10 + 1 }, (_, i) => [at + i * 10 * MIN, 40 + i * 10, true])

  test('from the speed of past charges that got full', () => {
    const h = feed(empty(), [[0, 30], ...ramp(MIN, 100), [2 * HOUR, 90], [DAY, 30], [DAY + MIN, 40, true]])
    expect(fullAt(h, { percent: 40, at: DAY + MIN })).toBe(DAY + MIN + HOUR)
    expect(fullAt(h, { percent: 100, at: DAY + 2 * HOUR })).toBe(0)
  })

  test('a charge unplugged while still rising, or with the PC off, does not count', () => {
    const rising = feed(empty(), [[0, 30], ...ramp(MIN, 90), [MIN + 55 * MIN, 85]])
    expect(fullAt(rising, { percent: 40, at: DAY })).toBeNull()
    const off = feed(empty(), [[0, 30], [MIN, 40, true], [3 * HOUR, 100, true], [4 * HOUR, 90]])
    expect(fullAt(off, { percent: 40, at: DAY })).toBeNull()
    const plateau = feed(empty(), [[0, 30], ...ramp(MIN, 90), [MIN + 60 * MIN, 90, true], [MIN + 70 * MIN, 90, true], [MIN + 80 * MIN, 85]])
    expect(fullAt(plateau, { percent: 40, at: DAY })).not.toBeNull()
  })
})

describe('the graph', () => {
  const reading = (minute: number, percent: number, charging = false) => ({ at: minute * MIN, percent, charging, mv: 3800 })

  test('a hole of more than 30 min cuts the line', () => {
    const { stretches } = graphParts([reading(0, 60), reading(10, 59), reading(41, 58), reading(50, 57)], 0, HOUR)
    expect(stretches.map((list) => list.map((r) => r.percent))).toEqual([[60, 59], [58, 57]])
  })

  test('a line already running starts at the edge, with the percent it had there', () => {
    const { stretches } = graphParts([reading(0, 60), reading(20, 50)], 10 * MIN, HOUR)
    expect(stretches).toEqual([[{ ...reading(10, 55) }, reading(20, 50)]])
    // The same across a hole: apart, only the thin line joins them
    const far = graphParts([reading(0, 60), reading(100, 50)], 50 * MIN, 2 * HOUR).stretches
    expect(far.map((list) => list.map((r) => [r.at / MIN, r.percent]))).toEqual([[[50, 55]], [[100, 50]]])
  })

  test('nothing since then: nothing drawn', () => {
    expect(graphParts([reading(0, 60)], HOUR, DAY)).toEqual({ stretches: [], charging: [] })
    expect(graphParts([], 0, DAY)).toEqual({ stretches: [], charging: [] })
  })

  test('charging times: one run together, from the edge, up to now at most', () => {
    const list = [reading(0, 40, true), reading(10, 50, true), reading(20, 60), reading(100, 30, true)]
    expect(graphParts(list, 0, 110 * MIN).charging).toEqual([[0, 20 * MIN], [100 * MIN, 110 * MIN]])
    expect(graphParts(list, 5 * MIN, 110 * MIN).charging[0]).toEqual([5 * MIN, 20 * MIN])
  })

  test('zoomed in on round percents, at least two spaces, within 0 to 100', () => {
    expect(percentScale([64, 73])).toEqual({ low: 60, high: 75, step: 5 })
    expect(percentScale([71, 72])).toEqual({ low: 65, high: 75, step: 5 })
    expect(percentScale([100])).toEqual({ low: 90, high: 100, step: 5 })
    expect(percentScale([2, 3])).toEqual({ low: 0, high: 10, step: 5 })
    expect(percentScale([31, 100])).toEqual({ low: 25, high: 100, step: 25 })
    expect(percentScale([])).toEqual({ low: 0, high: 100, step: 25 })
  })
})
