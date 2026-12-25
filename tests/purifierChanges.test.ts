import { beforeEach, expect, test, vi } from 'vitest'

// The air purifier's changes (purifierLive.ts): display, child lock and the auto preference only
// show in the purifier's full report, which lags minutes behind, so they're held on screen until a
// report shows them. Changing the same setting twice (on, then back off) must show the last one:
// the first used to stay held and flip it back on (found by user, 2026-12-18). VeSync is replaced
// by a small stand-in whose report stays at its old state.

const env = vi.hoisted(() => ({
  device: { display: false, childLock: false, on: true, mode: 'auto', level: 1, preference: 'default' },
  report: { display: false, childLock: false, preference: 'default' }, // the late full report
  powerFails: [] as { problem: string; code: number | null }[], // the next "turn on/off" answers, in order
  readTakes: 0, // ms: a read shows the state from when it was asked
  offline: false,
  timer: null as { id: number; total: number; remain: number; since: number } | null,
}))

vi.mock('../src/i18n', () => ({
  t: (text: string, values?: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (_, key) => String(values?.[key])),
  decimal: String,
}))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('../src/vesync', () => {
  class VesyncError extends Error {
    constructor(
      public problem: string,
      detail = '',
      public code: number | null = null,
    ) {
      super(detail || problem)
    }
  }
  const ok = async () => {}
  return {
    VesyncError,
    vesyncReady: () => true,
    subscribeVesync: () => () => {},
    readStatus: async () => {
      if (env.offline) throw new VesyncError('offline')
      const status = {
        on: env.device.on,
        mode: env.device.mode,
        level: env.device.level,
        filter: 80,
        airLevel: 1,
        pm25: 5,
        display: env.report.display,
        childLock: env.report.childLock,
        preference: env.report.preference,
        roomSize: 20,
        timer: env.timer,
      }
      if (env.readTakes) await new Promise((resolve) => setTimeout(resolve, env.readTakes))
      return status
    },
    setDisplay: async (on: boolean) => void (env.device.display = on),
    setChildLock: async (on: boolean) => void (env.device.childLock = on),
    setPreference: async (preference: string) => void (env.device.preference = preference),
    setPower: async (on: boolean) => {
      if (env.readTakes) await new Promise((resolve) => setTimeout(resolve, env.readTakes))
      const fail = env.powerFails.shift()
      if (fail) throw new VesyncError(fail.problem, '', fail.code)
      env.device.on = on
    },
    setMode: async (mode: string) => void (env.device.mode = mode),
    setLevel: async (level: number) => void ((env.device.level = level), (env.device.mode = 'manual')),
    readTimer: async () => null,
    clearTimer: ok,
    setTimer: ok,
    resetFilter: ok,
  }
})

vi.useFakeTimers()
;(globalThis as { window?: unknown }).window ??= globalThis

const { saveAirPurifier } = await import('../src/airPurifier')
saveAirPurifier({ on: true, refresh: 0 }) // no timed reads: only the ones after changes
const { startAirPurifier, send, getLive, checkNow } = await import('../src/purifierLive')
startAirPurifier()

// Every read and retry after the changes has run
const settle = () => vi.advanceTimersByTimeAsync(30_000)

beforeEach(async () => {
  env.device = { display: false, childLock: false, on: true, mode: 'auto', level: 1, preference: 'default' }
  env.report = { display: false, childLock: false, preference: 'default' }
  env.powerFails = []
  env.readTakes = 0
  env.offline = false
  env.timer = null
  await settle()
  await checkNow()
})

test('display on then off shows off, though the report is still the old one', async () => {
  send({ kind: 'display', on: true })
  await settle()
  expect(getLive().status?.display).toBe(true) // held: the report doesn't show it yet
  send({ kind: 'display', on: false })
  await settle()
  expect(env.device.display).toBe(false)
  expect(getLive().status?.display).toBe(false)
})

test('child lock on, off, on again shows on', async () => {
  send({ kind: 'childLock', on: true })
  send({ kind: 'childLock', on: false })
  send({ kind: 'childLock', on: true })
  await settle()
  expect(getLive().status?.childLock).toBe(true)
  env.report.childLock = true // the report catches up
  await checkNow()
  expect(getLive().status?.childLock).toBe(true)
})

test('two settings changed: each keeps its own last change', async () => {
  send({ kind: 'display', on: true })
  send({ kind: 'childLock', on: true })
  send({ kind: 'display', on: false })
  await settle()
  expect(getLive().status?.display).toBe(false)
  expect(getLive().status?.childLock).toBe(true)
})

test('preference changed twice shows the last one', async () => {
  send({ kind: 'preference', preference: 'quiet' })
  send({ kind: 'preference', preference: 'efficient' })
  await settle()
  expect(getLive().status?.preference).toBe('efficient')
  send({ kind: 'preference', preference: 'default' }) // back to what the report says
  await settle()
  expect(getLive().status?.preference).toBe('default')
})

test('mode and fan speed changed back and forth show the last one', async () => {
  send({ kind: 'level', level: 3 })
  send({ kind: 'mode', mode: 'auto' })
  await settle()
  expect(env.device.mode).toBe('auto')
  expect(getLive().status?.mode).toBe('auto')
  send({ kind: 'power', on: false })
  send({ kind: 'power', on: true })
  await settle()
  expect(getLive().status?.on).toBe(true)
})

test('the purifier not answering in time: tried once more, then it works', async () => {
  env.device.on = false
  await checkNow()
  env.powerFails = [{ problem: 'timeout', code: -11302000 }]
  send({ kind: 'power', on: true })
  await settle()
  expect(env.device.on).toBe(true)
  expect(getLive().status?.on).toBe(true)
  expect(getLive().failed).toBe(null)
})

test('refused with an unknown code: back as before, the code shown', async () => {
  env.powerFails = [{ problem: 'server', code: 11000000 }]
  send({ kind: 'power', on: false })
  await settle()
  expect(env.device.on).toBe(true)
  expect(getLive().status?.on).toBe(true)
  expect(getLive().failed?.text).toBe('VeSync answered with an error (11000000)')
})

test('a change made while the purifier is being read is not undone by that read', async () => {
  env.readTakes = 1000
  void checkNow() // the remote just opened
  await vi.advanceTimersByTimeAsync(500)
  send({ kind: 'power', on: false })
  const seen: unknown[] = []
  for (let i = 0; i < 100; i++) {
    await vi.advanceTimersByTimeAsync(100)
    seen.push(getLive().status?.on)
  }
  expect(env.device.on).toBe(false)
  expect(seen).not.toContain(true)
  expect(getLive().checking).toBe(false)
})

test('checks that fail keep the time of the last reading, so its timer goes on', async () => {
  env.timer = { id: 1, total: 7200, remain: 7200, since: Date.now() }
  await checkNow()
  const { at, status } = getLive()
  env.offline = true
  await vi.advanceTimersByTimeAsync(60_000)
  await checkNow()
  expect(getLive().problem).toBe('offline')
  expect(getLive().at).toBe(at)
  expect(getLive().tried).toBe(at + 60_000)
  expect(getLive().status).toEqual(status)
})
