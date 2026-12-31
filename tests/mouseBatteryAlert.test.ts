import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// The mouse battery's low warning (mouseBattery.ts): when the card for the pop-up shows and goes.
// The checks come from Rust as "mouse-battery" events: here they're sent by hand. localStorage
// and Tauri are replaced by small in-memory stand-ins.

const env = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, percentText: (n: number) => `${n}%`, plural: (n: number, one: string) => one, subscribe: () => () => {} }))
vi.mock('../src/dates', () => ({ clockTime: () => '', daysUntil: (at: number) => Math.round((at - Date.now()) / 86_400_000), weekdayName: () => 'a weekday', dayMonth: () => 'a date' }))
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (env.store.has(key) ? env.store.get(key) : fallback),
  write: (key: string, value: unknown) => env.store.set(key, value),
}))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: async () => {} }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    env.handlers.set(name, handler)
    return Promise.resolve(() => {})
  },
}))
vi.stubGlobal('window', { dispatchEvent: () => true })

type Battery = typeof import('../src/mouseBattery')
let battery: Battery

// A fresh start of SyncR with these settings
async function start(settings: Record<string, unknown> = { on: true, low: 15, evening: 0 }) {
  vi.resetModules()
  env.handlers.clear()
  env.store.set('syncr.mouseBattery', { ...settings, warned: true })
  battery = await import('../src/mouseBattery')
  battery.startMouseBattery()
}

// One check's answer (null: no answer)
function check(percent: number | null, charging = false) {
  const last = percent === null ? null : { percent, charging, millivolts: 3800, at: Date.now() }
  env.handlers.get('mouse-battery')!({ payload: { last, answering: percent !== null } })
}

const card = () => battery.loadLowAlert()

beforeEach(() => env.store.clear())

describe('low battery card', () => {
  test('shows once when it gets to the level, its percent follows', async () => {
    await start()
    check(40)
    check(16)
    expect(card()).toBeNull()
    check(15)
    const first = card()
    expect(first?.percent).toBe(15)
    check(14)
    expect(card()).toEqual({ percent: 14, at: first!.at })
  })

  test('after Done: not again until a charge above the level', async () => {
    await start()
    check(15)
    battery.closeLowAlert()
    check(14)
    check(16) // reading going up and down without charging
    check(15)
    expect(card()).toBeNull()
    check(14, true) // charging, still at or below the level: not enough
    check(12)
    expect(card()).toBeNull()
    check(50, true) // charged above it
    check(30)
    check(15)
    expect(card()?.percent).toBe(15)
  })

  test('after a charge nobody saw (PC asleep, another plug): again at the next low', async () => {
    await start()
    check(15)
    battery.closeLowAlert()
    check(24) // not enough to be sure
    check(15)
    expect(card()).toBeNull()
    check(null)
    check(100)
    expect(card()).toBeNull()
    check(15)
    expect(card()?.percent).toBe(15)
  })

  test('goes when charging starts', async () => {
    await start()
    check(10)
    expect(card()).not.toBeNull()
    check(10, true)
    expect(card()).toBeNull()
  })

  test('no answer leaves it as it is', async () => {
    await start()
    check(10)
    const shown = card()
    check(null)
    expect(card()).toEqual(shown)
  })

  test('a new start warns again, and a card from the last run waits for the first check', async () => {
    await start()
    check(10)
    battery.closeLowAlert()
    env.store.set('syncr.mouseBattery.alert', { percent: 10, at: 1 }) // left by a crash
    await start()
    expect(card()).toBeNull()
    check(10)
    expect(card()?.percent).toBe(10)
  })

  test('the level: raised above the percent shows it, lowered below it removes it', async () => {
    await start()
    check(20)
    expect(card()).toBeNull()
    battery.saveMouseBattery({ low: 25 })
    check(20)
    expect(card()?.percent).toBe(20)
    battery.saveMouseBattery({ low: 15 })
    check(20)
    expect(card()).toBeNull()
  })

  test('turning the module off removes it, and nothing shows while off', async () => {
    await start()
    check(10)
    battery.saveMouseBattery({ on: false })
    expect(card()).toBeNull()
    check(5)
    expect(card()).toBeNull()
  })
})

describe('evening warning', () => {
  const DAY = 24 * 3600 * 1000
  const on = { on: true, low: 15, evening: 21 }
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
  afterEach(() => void vi.useRealTimers())

  // Unplugged two days before at 100 %, now at this percent: what it lost a day is the drain
  function now(time: number, percent: number, perDay = 10) {
    vi.useFakeTimers({ now: time, toFake: ['Date'] })
    const unplugged = time - 2 * DAY
    const cycle = { unplugged, lastCharging: 100, start: unplugged, startPercent: percent + 2 * perDay, settled: true, end: time, endPercent: percent, done: false }
    env.store.set('syncr.mouseBattery.history', { readings: [{ at: time, percent, charging: false, mv: 3800 }], cycles: [cycle] })
    check(percent)
  }

  test('only from its hour, when the next day would bring it to the low level', async () => {
    await start(on)
    now(at(10, 20, 59), 25)
    expect(card()).toBeNull()
    now(at(10, 21), 40) // 27 h at 10 % a day: 29 % left
    expect(card()).toBeNull()
    now(at(10, 21), 25) // 14 % left
    expect(card()).toMatchObject({ percent: 25, evening: true })
  })

  test('once an evening, also after midnight and a restart, again the next one', async () => {
    await start(on)
    now(at(10, 21), 25)
    battery.closeLowAlert()
    now(at(10, 23), 24)
    expect(card()).toBeNull()
    await start(on)
    now(at(11, 1), 24)
    expect(card()).toBeNull()
    now(at(11, 21), 20)
    expect(card()?.evening).toBe(true)
  })

  test('not closed yet when SyncR restarts: still there that evening, gone the next day', async () => {
    await start(on)
    now(at(10, 21), 25)
    const first = card()
    vi.setSystemTime(at(11, 1))
    await start(on)
    expect(card()).toEqual(first)
    now(at(11, 1, 5), 24)
    expect(card()).toMatchObject({ percent: 24, evening: true })
    vi.setSystemTime(at(11, 21, 30)) // another evening: the check decides again
    await start(on)
    expect(card()).toBeNull()
  })

  test('after midnight it is still that evening, until 4:00', async () => {
    await start(on)
    now(at(11, 4), 16)
    expect(card()).toBeNull()
    now(at(11, 3, 59), 16)
    expect(card()?.evening).toBe(true)
  })

  test('its percent follows, the low card takes its place, charging removes it', async () => {
    await start(on)
    now(at(10, 21), 17)
    now(at(10, 21, 30), 16)
    expect(card()).toMatchObject({ percent: 16, evening: true })
    now(at(10, 22), 15)
    expect(card()).toMatchObject({ percent: 15 })
    expect(card()?.evening).toBeUndefined()
    check(15, true)
    expect(card()).toBeNull()
  })

  test('already low: not right after the low card, but later that evening', async () => {
    await start(on)
    now(at(10, 20), 15)
    battery.closeLowAlert()
    now(at(10, 21), 14)
    expect(card()).toBeNull()
    now(at(10, 23, 1), 14)
    expect(card()?.evening).toBe(true)
  })

  test('left open all night, it goes at 4:00', async () => {
    await start(on)
    now(at(10, 21), 25)
    now(at(11, 4), 24)
    expect(card()).toBeNull()
  })

  test('drain not known yet: nothing', async () => {
    await start(on)
    vi.useFakeTimers({ now: at(10, 21), toFake: ['Date'] })
    check(25)
    expect(card()).toBeNull()
  })

  test('off: nothing, and turning it off removes the card', async () => {
    await start({ ...on, evening: 0 })
    now(at(10, 21), 25)
    expect(card()).toBeNull()
    await start(on)
    now(at(10, 21), 25)
    expect(card()).not.toBeNull()
    battery.saveMouseBattery({ evening: 0 })
    expect(card()).toBeNull()
  })
})
