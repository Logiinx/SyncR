import { beforeEach, expect, test, vi } from 'vitest'

// The air purifier's changes (purifierLive.ts): display, child lock and the auto preference only
// show in the purifier's full report, which lags minutes behind, so they're held on screen until a
// report shows them. Changing the same setting twice (on, then back off) must show the last one:
// the first used to stay held and flip it back on (found by user, 2026-12-18). VeSync is replaced
// by a small stand-in whose report stays at its old state.

const env = vi.hoisted(() => ({
  device: { display: false, childLock: false, on: true, mode: 'auto', level: 1, preference: 'default' },
  report: { display: false, childLock: false, preference: 'default' }, // the late full report
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text, decimal: String }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('../src/vesync', () => {
  class VesyncError extends Error {
    problem = 'server'
  }
  const ok = async () => {}
  return {
    VesyncError,
    vesyncReady: () => true,
    subscribeVesync: () => () => {},
    readStatus: async () => ({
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
      timer: null,
    }),
    setDisplay: async (on: boolean) => void (env.device.display = on),
    setChildLock: async (on: boolean) => void (env.device.childLock = on),
    setPreference: async (preference: string) => void (env.device.preference = preference),
    setPower: async (on: boolean) => void (env.device.on = on),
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
