import { describe, expect, test, vi } from 'vitest'

// The mouse battery's history (mouseBatteryHistory.ts): which readings are kept, charge cycles,
// the jump after unplugging, drain per day, time left and the corrected percent while charging.

const saved = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => saved.value ?? fallback, write: () => {} }))

import {
  addReading,
  chargeStart,
  chargingSince,
  correctedNow,
  drainedFast,
  fullAt,
  graphParts,
  jump,
  lastCharged,
  lineAt,
  loadHistory,
  momentAt,
  perDay,
  percentScale,
  shownReadings,
  smoothed,
  timeLeft,
  type History,
} from '../src/mouseBatteryHistory'

const MIN = 60 * 1000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const empty = (): History => ({ readings: [], cycles: [] })

// Days from the last reading to the low level (20 %)
const daysToLow = (h: History, low = 20) => {
  const now = h.readings[h.readings.length - 1].at
  const left = timeLeft(h, low, now)
  return left && (left.at - now) / DAY
}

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

  test('a clock that was ahead: its readings go, the next ones are added', () => {
    let h = feed(empty(), [[0, 90, true], [MIN, 80], [20 * MIN, 75]])
    h = feed(h, [[20 * DAY, 70]]) // the clock jumped 20 days ahead
    h = feed(h, [[30 * MIN, 70], [31 * MIN, 65]]) // and was set right
    expect(h.readings.map((r) => r.at / MIN)).toEqual([0, 1, 20, 30, 31])
    expect(h.cycles).toHaveLength(1)
    expect(h.cycles[0]).toMatchObject({ unplugged: MIN, end: 31 * MIN, endPercent: 65 })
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

  // Unplugged at 0, down to 25 %, then charged with the PC off: found full, off its cable
  const start: [number, number, boolean?][] = [[0, 95, true], [MIN, 100], [61 * MIN, 100], [61 * MIN + 20 * MIN, 95], [5 * DAY, 25]]
  const back: [number, number, boolean?][] = [[5 * DAY + 12 * HOUR, 100], [5 * DAY + 13 * HOUR + MIN, 100], [6 * DAY, 90]]

  test('charged with the PC off: the charge ends at its last reading, the next one starts when it is back', () => {
    const h = feed(empty(), [...start, ...back])
    expect(h.cycles).toHaveLength(2)
    expect(h.cycles[0]).toMatchObject({ unplugged: MIN, end: 5 * DAY, endPercent: 25, done: true })
    expect(h.cycles[1]).toMatchObject({ unplugged: 5 * DAY + 12 * HOUR, startPercent: 100, end: 6 * DAY, endPercent: 90, done: false })
    expect(jump(h.cycles[1])).toBeNull() // never read on the charger
    expect(lastCharged(h)).toBe(5 * DAY + 12 * HOUR)
    expect(chargeStart(h)).toBe(5 * DAY + 12 * HOUR)
    expect(correctedNow(feed(empty(), [...start, back[0]]), { percent: 100, charging: false })).toBeNull()
  })

  test('one step up is not a charge, two are', () => {
    expect(feed(empty(), [...start, [6 * DAY, 30]]).cycles).toHaveLength(1)
    expect(feed(empty(), [...start, [6 * DAY, 35]]).cycles).toHaveLength(2)
  })

  test('a first charge nobody saw starts the first cycle', () => {
    const h = feed(empty(), [[0, 40], [DAY, 100], [2 * DAY, 90]])
    expect(h.cycles).toHaveLength(1)
    expect(h.cycles[0]).toMatchObject({ unplugged: DAY, endPercent: 90, done: false })
  })

  test('saved before as one long charge: cut in two when read, the same as seen live, once', () => {
    for (const after of [back, [...back, [7 * DAY, 88, true], [7 * DAY + HOUR, 100, true], [7 * DAY + 2 * HOUR, 100]] as typeof back]) {
      const live = feed(empty(), [...start, ...after])
      const [first, second, ...rest] = live.cycles
      const { end, endPercent, done } = second
      saved.value = { ...live, cycles: [{ ...first, end, endPercent, done, used: 40 }, ...rest] }
      expect(loadHistory()).toEqual(live)
      saved.value = live
      expect(loadHistory()).toBe(live)
    }
    // Its start older than the readings kept: left as it is
    const live = feed(empty(), [...start, ...back])
    const long = { ...live.cycles[0], end: 6 * DAY, endPercent: 90, done: false }
    saved.value = { readings: live.readings.slice(2), cycles: [long] }
    expect(loadHistory().cycles).toEqual([long])
    saved.value = null
  })
})

describe('numbers shown', () => {
  test('too short to say: under 6 h or under 2 points', () => {
    let h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [5 * HOUR, 83]])
    expect(daysToLow(h)).toBeNull()
    h = feed(h, [[8 * HOUR, 84]])
    expect(daysToLow(h)).toBeNull() // 6 h but 1 point
  })

  test('no past charge to learn from: a straight line from the running cycle, to the low level', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [DAY + 61 * MIN, 79]])
    expect(daysToLow(h)).toBeCloseTo((79 - 20) / 6)
    expect(timeLeft(h, 20)!.hours).toBeNull()
    expect(timeLeft(h, 79, 0)).toEqual({ at: 0, hours: 0, path: [] }) // at the low level
  })

  test('a fresh cycle uses the last cycles until it says enough', () => {
    const h = feed(empty(), [
      [0, 95, true], [MIN, 90], [61 * MIN, 90], [DAY + 61 * MIN, 80], // 10 a day
      [2 * DAY, 90, true], [2 * DAY + MIN, 85], [2 * DAY + 61 * MIN, 84], [3 * DAY + 61 * MIN, 80], // 4 a day
      [4 * DAY, 90, true], [4 * DAY + MIN, 85], // fresh
    ])
    expect(daysToLow(h)).toBeCloseTo((85 - 20) / 7)
  })

  test('charging: no time left', () => {
    const h = feed(empty(), [[0, 95, true], [MIN, 88], [61 * MIN, 85], [DAY + 61 * MIN, 79], [DAY + 2 * HOUR, 85, true]])
    expect(daysToLow(h)).toBeNull()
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

describe('time left learned from past charges', () => {
  // A charge from 100 to 20 %, 10 h of use a day (8:00 to 18:00): slow, then fast, then slow.
  // hours: how long it lasts in all; the percent by 5, the voltage finer, like the real mouse
  const level = (part: number) => 100 - 80 * (part < 0.4 ? part * 0.5 : part < 0.6 ? 0.2 + (part - 0.4) * 3 : 0.8 + (part - 0.6) * 0.5)
  function charge(at: number, hours: number, stop = hours): [at: number, percent: number, charging: boolean, mv: number][] {
    const list: [number, number, boolean, number][] = [[at, 100, true, 4200]]
    for (let minute = 0; minute <= stop * 60; minute += 10) {
      const exact = level(minute / 60 / hours)
      const day = Math.floor(minute / 600)
      list.push([at + MIN + day * DAY + (minute - day * 600) * MIN, Math.ceil(exact / 5) * 5, false, 3400 + Math.round(exact * 7)])
    }
    return list
  }
  const live = (list: ReturnType<typeof charge>, history = empty()) =>
    list.reduce((h, [at, percent, charging, mv]) => addReading(h, { at, percent, charging, mv }), history)
  const one = live(charge(0, 60))
  const next = (stop: number) => live(charge(10 * DAY, 60, stop), one)

  test('hours of use: only the time awake, and one point per half hour', () => {
    const cycle = next(0).cycles[0]
    expect(cycle.done).toBe(true)
    expect(cycle.used).toBeGreaterThan(58) // 60, minus the first minutes of each day
    expect(cycle.used).toBeLessThanOrEqual(60)
    expect(cycle.curve!.length).toBe(Math.floor(cycle.used! / 0.5))
  })

  test('close all along, where a straight line is not', () => {
    for (const used of [5, 15, 25, 35, 45, 55]) {
      const left = timeLeft(next(used), 20, 10 * DAY)!
      expect(Math.abs(left.hours! - (60 - used))).toBeLessThan(2.5)
    }
  })

  test('the way down: from now at this percent, never back up, to the low level when it gets there', () => {
    const left = timeLeft(next(20), 20, 0)!
    expect(left.path[0]).toEqual([0, next(20).readings.at(-1)!.percent])
    expect(left.path.at(-1)).toEqual([left.at, 20])
    left.path.slice(1).forEach(([at, percent], i) => {
      expect(at).toBeGreaterThanOrEqual(left.path[i][0])
      expect(percent).toBeLessThan(left.path[i][1])
    })
  })

  test('a lower level always comes later, also under the lowest percent ever seen', () => {
    const h = next(20)
    const at = [50, 40, 30, 25, 20, 15, 10, 5].map((low) => timeLeft(h, low, 0)!.at)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(new Set(at).size).toBe(at.length)
  })

  test('nothing used while it sleeps: the time left counts from now', () => {
    const h = next(20)
    expect(timeLeft(h, 20, 20 * DAY)!.at - timeLeft(h, 20, 11 * DAY)!.at).toBe(9 * DAY)
  })

  test('charges that began low, stopped early or gave no voltage teach nothing', () => {
    const early = live(charge(10 * DAY, 60, 10), live(charge(0, 60, 20)))
    expect(timeLeft(early, 20, 0)?.hours ?? null).toBeNull()
    const noVolts = live([...charge(0, 60), ...charge(10 * DAY, 60, 20)].map(([at, percent, on]) => [at, percent, on, 0]))
    expect(noVolts.cycles[0].used).toBeGreaterThan(58)
    expect(noVolts.cycles[0].curve).toBeUndefined()
    expect(timeLeft(noVolts, 20, 0)!.hours).toBeNull()
  })

  test('charges saved before: filled in from the readings, not when these are gone', () => {
    const full = next(20)
    const old = { ...full, cycles: full.cycles.map(({ used: _u, curve: _c, ...cycle }) => cycle) }
    saved.value = old
    expect(loadHistory()).toEqual(full)
    saved.value = { ...old, readings: old.readings.slice(5) }
    expect(loadHistory().cycles[0].used).toBeUndefined()
    expect(loadHistory().cycles[1].used).toBe(full.cycles[1].used)
    saved.value = null
  })

  // Three usual charges of 60 h, then this one
  const usual = live(charge(20 * DAY, 60), live(charge(10 * DAY, 60), one))
  const after = (hours: number, stop?: number, h = usual) => live(charge(30 * DAY, hours, stop), h)
  const fast = (h: History) => h.cycles.map((c) => drainedFast(c, h.cycles))
  const plugged = (h: History) => live([[60 * DAY, 100, true, 4200]], h)

  test('drained fast: far fewer hours of use than the others for the same way down', () => {
    expect(fast(after(35))).toEqual([false, false, false, true])
    expect(fast(plugged(after(35)))).toEqual([false, false, false, true])
    expect(fast(after(50)).at(-1)).toBe(false)
    expect(fast(after(90)).at(-1)).toBe(false)
  })

  test('drained fast: a running charge is only compared with the part it went through', () => {
    // At every hour of a usual charge, its steep middle included: never orange
    for (let hour = 1; hour <= 60; hour++) expect(fast(after(60, hour))).toEqual([false, false, false, false])
    expect(fast(after(30, 1)).at(-1)).toBe(false) // too little to say
    expect(fast(after(30, 16)).at(-1)).toBe(true) // halfway down
  })

  test('drained fast: a charge plugged in early, its curve gone', () => {
    const h = plugged(after(25, 11))
    expect(h.cycles[3].curve).toBeUndefined()
    expect(h.cycles[3].endPercent).toBeGreaterThan(65)
    expect(fast(h).at(-1)).toBe(true)
    expect(fast(plugged(after(60, 26))).at(-1)).toBe(false)
  })

  test('drained fast: not told with 2 others, from a low start, or without the hours of use', () => {
    const h = after(35)
    const last = h.cycles[3]
    expect(drainedFast(last, h.cycles.slice(1))).toBe(false)
    expect(drainedFast({ ...last, startPercent: 80 }, h.cycles)).toBe(false)
    expect(drainedFast({ ...last, used: undefined }, h.cycles)).toBe(false)
  })

  test('only the last 10 curves stay, the hours of use for good', () => {
    let h = empty()
    for (let i = 0; i < 13; i++) h = live(charge(i * 10 * DAY, 60), h)
    expect(h.cycles.map((c) => !!c.curve)).toEqual([false, false, ...Array(11).fill(true)])
    expect(h.cycles.every((c) => c.used! > 58)).toBe(true)
  })
})

describe('pop-up details', () => {
  test('charging since: the first reading of the current charge', () => {
    const h = feed(empty(), [[0, 50, true], [HOUR, 60], [2 * HOUR, 59], [3 * HOUR, 70, true], [4 * HOUR, 80, true]])
    expect(chargingSince(h)).toBe(3 * HOUR)
    expect(chargingSince(feed(h, [[5 * HOUR, 70]]))).toBeNull()
    expect(chargingSince(empty())).toBeNull()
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
    const perDrain = h.cycles.slice(0, 2).map((c) => perDay(c)!)
    expect(daysToLow(h)).toBeCloseTo((85 - 20) / ((perDrain[0] + perDrain[1]) / 2))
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

  test('the smooth line: from each level to the next, by the time in use', () => {
    const steps = [reading(0, 80), reading(20, 80), reading(40, 75), reading(60, 75), reading(80, 70), reading(100, 70)]
    // The latest level stays flat
    expect(smoothed(steps).map((r) => r.percent)).toEqual([80, 77.5, 75, 72.5, 70, 70])
    // Asleep from 20 to 400: flat meanwhile
    const night = [reading(0, 80), reading(20, 80), reading(400, 80), reading(420, 75)]
    expect(smoothed(night).map((r) => r.percent)).toEqual([80, 77.5, 77.5, 75])
    // Never in use between two levels: as read
    expect(smoothed([reading(0, 80), reading(400, 80), reading(800, 75)]).map((r) => r.percent)).toEqual([80, 80, 75])
    // A big fall while nothing was read: not moved before it
    expect(smoothed([reading(0, 80), reading(20, 80), reading(4000, 30)]).map((r) => r.percent)).toEqual([80, 80, 30])
    expect(smoothed([])).toEqual([])
  })

  test('the smooth line: plugging in and unplugging stay sharp', () => {
    const list = [reading(0, 40), reading(20, 40), reading(40, 50, true), reading(60, 50, true), reading(80, 60, true), reading(100, 60, true), reading(120, 55)]
    expect(smoothed(list).map((r) => r.percent)).toEqual([40, 40, 50, 55, 60, 60, 55])
  })

  test('this charge starts when the last one seen was plugged in', () => {
    expect(chargeStart(empty())).toBeNull()
    const before = feed(empty(), [[0, 40], [10 * MIN, 30]])
    expect(chargeStart(before)).toBeNull()
    const charged = feed(before, [[HOUR, 40, true], [2 * HOUR, 90, true], [3 * HOUR, 90], [5 * HOUR, 85]])
    expect(chargeStart(charged)).toBe(HOUR)
    // Plugged in again: the same one until it's unplugged
    const again = feed(charged, [[2 * DAY, 60, true], [2 * DAY + HOUR, 90, true]])
    expect(chargeStart(again)).toBe(HOUR)
    expect(chargeStart(feed(again, [[2 * DAY + 2 * HOUR, 90]]))).toBe(2 * DAY)
    // Longer ago than the readings kept: from the first one
    const old = { ...charged, readings: charged.readings.slice(-1) }
    expect(chargeStart(old)).toBe(5 * HOUR)
  })

  test('every moment says something: the nearest reading, asleep, the guess', () => {
    const list = [reading(0, 80), reading(10, 79), reading(20, 78), reading(500, 77)]
    const path: [number, number][] = [[600 * MIN, 77], [1200 * MIN, 47]]
    const at = (minute: number) => momentAt(list, list, path, minute * MIN, 600 * MIN)
    expect(at(0)).toMatchObject({ kind: 'reading', percent: 80 })
    expect(at(6)).toMatchObject({ kind: 'reading', at: 10 * MIN, percent: 79, said: list[1] })
    expect(at(28)).toMatchObject({ kind: 'reading', at: 20 * MIN }) // right after it
    expect(at(200)).toEqual({ kind: 'asleep', at: 200 * MIN, percent: 78, from: 20 * MIN, to: 500 * MIN })
    expect(at(495)).toMatchObject({ kind: 'reading', at: 500 * MIN })
    expect(at(590)).toMatchObject({ kind: 'reading', at: 500 * MIN }) // under 2 h: not called asleep
    expect(at(900)).toEqual({ kind: 'guess', at: 900 * MIN, percent: 62 })
    expect(momentAt(list, list, [], 900 * MIN, 900 * MIN)).toMatchObject({ kind: 'asleep', from: 500 * MIN, to: 900 * MIN })
    expect(momentAt(list, list, path, -DAY, 600 * MIN)).toBeNull()
    expect(momentAt([], [], path, 0, 600 * MIN)).toBeNull()
  })

  test('how high a line is between its points, and past its ends', () => {
    expect([0, 10, 15, 20, 30].map((at) => lineAt([[10, 80], [20, 60]], at))).toEqual([80, 80, 70, 60, 60])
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
