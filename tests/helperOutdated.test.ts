import { beforeEach, expect, test, vi } from 'vitest'

// The bar that says that the admin helper needs its update (adminHelper.ts, helperOutdated): only
// after two answers in a row, and also when Windows starts the helper after SyncR.

let answers: (string | null)[] = []
let looks = 0
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async () => {
    const answer = answers[Math.min(looks++, answers.length - 1)]
    if (answer === null) throw new Error('no answer')
    return answer
  },
}))
const { helperOutdated } = await import('../src/adminHelper')

async function start(...states: (string | null)[]) {
  answers = states
  const result = helperOutdated()
  await vi.runAllTimersAsync()
  return result
}

beforeEach(() => {
  vi.useFakeTimers()
  looks = 0
})

test('outdated twice in a row: yes', async () => {
  expect(await start('outdated')).toBe(true)
  expect(looks).toBe(2)
})

test('fine, or never set up: no, without looking again', async () => {
  for (const state of ['ok', 'noHelper', 'unsupported', 'noPawnio']) {
    looks = 0
    expect(await start(state)).toBe(false)
    expect(looks).toBe(1)
  }
})

test('busy for a moment looks outdated once: no', async () => {
  expect(await start('outdated', 'ok')).toBe(false)
})

test('started by Windows after SyncR: still found', async () => {
  expect(await start('notRunning', 'notRunning', 'outdated')).toBe(true)
  looks = 0
  expect(await start('notRunning', null, 'notRunning', 'outdated')).toBe(true)
})

test('stays stopped: no, and it stops looking', async () => {
  expect(await start('notRunning')).toBe(false)
  expect(looks).toBe(5)
})
