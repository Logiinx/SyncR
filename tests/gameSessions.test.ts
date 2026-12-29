import { describe, expect, it, vi } from 'vitest'
import { lineOf, sessionsOf, startOf, type Run, type RunLine } from '../src/gameSessions'

vi.mock('../src/invoke', () => ({ invoke: vi.fn() }))

// A minute at 60 frames a second, 30 of them real, all held back by the graphics card
const run = (when: string, more: Partial<Run> = {}): Run => ({ file: `2026-12-${when} larp.txt`, lasts: 60, played: 60, shown: 3600, real: 1800, realFor: 60, held: [60, 0, 0], stutters: 1, marks: 0, ...more })

describe('sessions of a game', () => {
  it('reads when a run began', () => {
    expect(startOf('2026-12-29 00-41-24 a game 12-30.txt')).toBe(new Date(2026, 11, 29, 0, 41, 24).getTime())
  })

  it('puts runs less than 15 minutes apart together, the newest session first', () => {
    const runs = [run('28 10-00-00'), run('28 10-15-59'), run('28 10-31-59'), run('28 23-58-00'), run('29 00-05-00')]
    // 15 min after the end of the one before is another session; the day doesn't matter
    expect(sessionsOf(runs).map((session) => session.files.map((file) => file.slice(8, 19)))).toEqual([
      ['28 23-58-00', '29 00-05-00'],
      ['28 10-31-59'],
      ['28 10-00-00', '28 10-15-59'],
    ])
    expect(sessionsOf([])).toEqual([])
  })

  it('weighs each run by the time played', () => {
    const long = run('28 10-05-00', { played: 180, shown: 180 * 100, real: 90 * 50, realFor: 90, held: [90, 45, 0], stutters: 4, marks: 2 })
    const [session] = sessionsOf([run('28 10-00-00'), long])
    expect(session).toMatchObject({ start: startOf('2026-12-28 10-00-00'), played: 240, shown: 90, real: 42, held: { gpu: 62.5, cpu: 18.75, fps: 0 }, stutters: 5, marks: 2 })
  })

  it('has no real frames of its own to tell when none are generated', () => {
    expect(sessionsOf([run('28 10-00-00', { real: 0, realFor: 0 })])[0].real).toBeNull()
    expect(sessionsOf([run('28 10-00-00', { real: 3590 })])[0].real).toBeNull()
  })
})

describe('the line of a session', () => {
  const points = (...from: number[]): RunLine['points'] => from.map((at) => [at, 60, 30, 'gpu'])
  const first: RunLine = { file: '2026-12-28 10-00-00 larp.txt', points: points(0, 5, 20, 80, 85), stutters: [1, 22.5, 60], marks: [[83, '10:01'], [200, '10:03']] }
  const second: RunLine = { file: '2026-12-28 10-05-00 larp.txt', points: points(5, 10), stutters: [2, 12], marks: [] }

  it('cuts out the time not played', () => {
    const line = lineOf([second, first]) // whatever the order
    expect(line.points.map((point) => point.x)).toEqual([0, 5, 10, 15, 20, 25, 30])
    expect(line.played).toBe(35)
    // Away for 10 s: nothing shows. For 55 s: neither. Started again: a break.
    expect(line.breaks).toEqual([25])
    expect(line.points.map((point) => point.afterBreak)).toEqual([false, false, false, false, false, true, false])
    expect(line.points[5].at).toBe(startOf(second.file) + 5000)
  })

  it('breaks after a minute away', () => {
    expect(lineOf([{ ...first, points: points(0, 64, 129) }]).breaks).toEqual([10]) // 59 s, then 60 s
  })

  it('puts stutters and marks where they were', () => {
    const line = lineOf([first, second])
    expect(line.stutters).toEqual([1, 12.5, 15, 25, 32]) // 60: while away; 2: before the run's first point
    expect(line.marks).toEqual([{ x: 18, clock: '10:01' }, { x: 25, clock: '10:03' }])
  })

  it('stays empty without anything played', () => {
    expect(lineOf([])).toEqual({ points: [], played: 0, breaks: [], stutters: [], marks: [] })
    expect(lineOf([{ ...first, points: [] }, second]).breaks).toEqual([])
  })
})
