import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// Instant updates: the release's notes in instant mail's queue (instantMail.ts sorts them from
// mail signals), and when the chosen check pauses for the 6-hour safety check (updateSignal.ts).
// localStorage and the instant mail status are replaced by small in-memory stand-ins.

const env = vi.hoisted(() => ({ store: new Map<string, unknown>(), instantOn: true }))

vi.stubGlobal('window', globalThis)
vi.stubGlobal('__APP_VERSION__', '3.4.2')
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/gmail', () => ({ gmailApi: async () => ({}), googleApi: async () => ({}), loadAccounts: () => [] }))
vi.mock('../src/mailAlerts', () => ({ checkMail: async () => {} }))
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (env.store.has(key) ? env.store.get(key) : fallback),
  write: (key: string, value: unknown) => env.store.set(key, value),
}))

const { signalDelay, sortSignals } = await import('../src/instantMail')
vi.doMock('../src/instantMail', () => ({ instantOn: () => env.instantOn }))
const { checkEvery, lastNote, noteFound, noteLooks, noteSignal, signalsWork } = await import('../src/updateSignal')

const note = (version: string) => ({ ackId: 'a', message: { data: btoa(version), attributes: { syncr: 'update' } } })
const mail = { ackId: 'b', message: { data: btoa('{"emailAddress":"x","historyId":1}') } }

describe('sorting the queue', () => {
  test('a mail signal checks the mail, a note gives its version', () => {
    expect(sortSignals([mail])).toEqual({ mail: true, versions: [] })
    expect(sortSignals([note('v0.89.0')])).toEqual({ mail: false, versions: ['v0.89.0'] })
    expect(sortSignals([note('test'), mail])).toEqual({ mail: true, versions: ['test'] })
  })

  test('a note with broken data is still a note', () => {
    const broken = { ackId: 'c', message: { data: '%%%', attributes: { syncr: 'update' } } }
    expect(sortSignals([broken])).toEqual({ mail: false, versions: [''] })
    expect(sortSignals([{ ackId: 'd' }])).toEqual({ mail: true, versions: [] })
    // How late it came: only of those sent while SyncR was waiting, not left from before
    const at = (seconds: number) => ({ ackId: 'e', message: { publishTime: new Date(seconds * 1000).toISOString() } })
    expect(signalDelay([at(10), at(105), at(110), { ackId: 'f' }], 100_000, 130_000)).toBe(25_000)
    expect(signalDelay([at(10), { ackId: 'f', message: { publishTime: '?' } }], 100_000, 130_000)).toBe(0)
  })
})

describe('pausing the chosen check', () => {
  beforeEach(() => {
    env.store.clear()
    env.instantOn = true
  })

  test('the chosen check runs until a first note comes', () => {
    expect(signalsWork()).toBe(false)
    expect(checkEvery(1)).toBe(1)
    noteSignal('test')
    expect(signalsWork()).toBe(true)
    expect(checkEvery(1)).toBe(360)
    expect(checkEvery(15)).toBe(360)
  })

  test('never more often than chosen, and not at all with "only at start-up"', () => {
    noteSignal('v0.89.0')
    expect(checkEvery(0)).toBe(0)
    expect(checkEvery(720)).toBe(720)
  })

  test('instant mail stopped: the chosen check comes back', () => {
    noteSignal('v0.89.0')
    env.instantOn = false
    expect(checkEvery(1)).toBe(1)
  })

  test('a version no note announced: notes stopped, until the next one', () => {
    noteSignal('v0.89.0')
    noteFound('0.89.0', true) // the one announced: still fine
    expect(signalsWork()).toBe(true)
    noteSignal('test') // the button's test note keeps the version announced
    noteFound('0.89.0', true)
    expect(signalsWork()).toBe(true)
    noteFound('0.90.0', true)
    expect(signalsWork()).toBe(false)
    expect(checkEvery(1)).toBe(1)
    noteSignal('v0.91.0')
    expect(signalsWork()).toBe(true)
  })

  test('GitHub still answers with the version before the announced one: the notes work', () => {
    noteSignal('v0.91.0')
    noteFound('0.90.0', true)
    expect(signalsWork()).toBe(true)
  })
})

// 99.x: newer than any SyncR these tests run in
describe('an announced version not found yet', () => {
  beforeEach(() => {
    env.store.clear()
    env.instantOn = true
  })

  test('the chosen check stays until a check finds it', () => {
    noteSignal('v99.1.0')
    expect(checkEvery(60)).toBe(60)
    expect(lastNote()).toMatchObject({ version: '99.1.0', foundAt: undefined })
    noteFound('99.0.0', true) // GitHub still shows the one before
    expect(checkEvery(60)).toBe(60)
    noteFound('99.1.0', true)
    expect(checkEvery(60)).toBe(360)
    expect(lastNote()?.foundAt).toBeTypeOf('number')
  })

  test('the same note again changes nothing', () => {
    expect(noteSignal('v99.1.0')).toBe(true)
    noteFound('99.1.0', false)
    const before = lastNote()
    expect(noteSignal('v99.1.0')).toBe(false)
    expect(noteSignal('test')).toBe(false)
    expect(noteSignal('')).toBe(false)
    expect(lastNote()).toEqual(before)
  })

  test('found at start-up or by hand before its note: the notes still work', () => {
    noteSignal('v99.1.0')
    noteFound('99.2.0', false)
    expect(signalsWork()).toBe(true)
  })

  test('a version this SyncR already has is not waited for', () => {
    expect(noteSignal('v0.1.0')).toBe(false)
    expect(checkEvery(60)).toBe(360)
    expect(lastNote()).toBeNull()
  })
})

describe('the looks after a note', () => {
  let looks: number[] = [] // seconds since the test began
  let lastLook = 0
  let found = ''
  let start = 0
  let notes: ReturnType<typeof noteLooks>
  const seconds = (n: number) => vi.advanceTimersByTime(n * 1000)

  beforeEach(() => {
    env.store.clear()
    vi.useFakeTimers()
    start = Date.now()
    looks = []
    found = ''
    lastLook = start - 5_000 // it just looked: a new version doesn't wait for the minute
    const look = () => {
      lastLook = Date.now()
      looks.push((lastLook - start) / 1000)
    }
    notes = noteLooks({ look, lastLook: () => lastLook, found: () => found })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test('at once, then again soon, until 3 minutes', () => {
    notes.came('v99.1.0')
    seconds(600)
    expect(looks).toEqual([0, 10, 20, 40, 60, 180])
  })

  test('stops once found, and when the app closes the button', () => {
    notes.came('v99.1.0')
    seconds(15)
    found = '99.1.0'
    seconds(600)
    expect(looks).toEqual([0, 10])
    notes.came('v99.2.0')
    seconds(1)
    notes.stop()
    seconds(600)
    expect(looks).toEqual([0, 10, 615])
  })

  test('already found before its note: no look, and the note counts as found', () => {
    found = '99.1.0'
    notes.came('v99.1.0')
    seconds(600)
    expect(looks).toEqual([])
    expect(lastNote()?.foundAt).toBe(start)
  })

  test('a note sent twice does not stop the series, a test note looks once', () => {
    notes.came('v99.1.0')
    seconds(5)
    notes.came('v99.1.0')
    seconds(30)
    expect(looks).toEqual([0, 10, 20])
    seconds(600)
    looks.length = 0
    notes.came('test')
    seconds(600)
    expect(looks).toHaveLength(1)
  })

  test('a flood of notes (one a second for 10 minutes): a few looks a minute at most', () => {
    for (let i = 0; i < 600; i++) {
      notes.came(i % 2 ? 'test' : `v99.${i}.0`)
      seconds(1)
    }
    expect(looks.length).toBeLessThanOrEqual(30)
  })
})
