import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// A phone's page: its size, whether the cursor is in a text field, and what listens to its size
const page = { innerWidth: 411, innerHeight: 840 }
let inField = false
let touch = true
let resized = () => {}
let inFront = true // false: another app is
let selected = false
let androidApp = false
let floating = false

vi.mock('../src/platform', () => ({ isAndroidApp: () => androidApp }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => ({ shown: floating }) }))
vi.mock('../src/useNarrow', () => ({ isTouchScreen: () => touch }))

async function start() {
  vi.resetModules()
  return (await import('../src/phoneKeyboard')).keyboardOpen
}
function resize(innerWidth: number, innerHeight: number) {
  Object.assign(page, { innerWidth, innerHeight })
  vi.stubGlobal('innerWidth', innerWidth)
  vi.stubGlobal('innerHeight', innerHeight)
  resized()
}

beforeEach(() => {
  vi.useFakeTimers()
  inFront = true
  selected = false
  androidApp = false
  floating = false
  inField = false
  touch = true
  resized = () => {}
  resize(411, 840)
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('document', {
    activeElement: { matches: () => inField, isContentEditable: true, blur: () => (inField = false) },
    addEventListener: () => {},
    hasFocus: () => inFront,
    get hidden() { return !inFront },
  })
  vi.stubGlobal('getSelection', () => ({ isCollapsed: !selected }))
  vi.stubGlobal('addEventListener', (_: string, run: () => void) => (resized = run))
})
afterEach(() => vi.useRealTimers())

test('opens and closes with the cursor in a field', async () => {
  const open = await start()
  expect(open()).toBe(false)
  inField = true
  resize(411, 520)
  expect(open()).toBe(true)
  resize(411, 840) // closed with Back: the cursor goes a moment later (below)
  expect(open()).toBe(false)
})

test('a split screen is not a keyboard, but one opened in it is', async () => {
  const open = await start()
  resize(411, 420)
  inField = true
  resize(411, 420)
  expect(open()).toBe(false)
  resize(411, 250)
  expect(open()).toBe(true)
})

test('folding and unfolding: each width has its own height', async () => {
  const open = await start()
  resize(750, 800)
  inField = true
  resize(750, 480)
  expect(open()).toBe(true)
  resize(411, 840)
  expect(open()).toBe(false)
  resize(411, 520)
  expect(open()).toBe(true)
})

test('the icon row shown with a real keyboard, and a PC window, do not count', async () => {
  const open = await start()
  inField = true
  resize(411, 780)
  expect(open()).toBe(false)
  touch = false
  resize(411, 400)
  expect(open()).toBe(false)
})

async function openThenClose() {
  await start()
  inField = true
  resize(411, 520)
  resize(411, 840)
}

test('closing it takes the cursor out of the field', async () => {
  await openThenClose()
  vi.advanceTimersByTime(1000)
  expect(inField).toBe(false)
})

test('in the Android app: closed takes the cursor out, made floating does not', async () => {
  androidApp = true
  await openThenClose()
  await vi.advanceTimersByTimeAsync(1000)
  expect(inField).toBe(false)
  floating = true
  await openThenClose()
  await vi.advanceTimersByTimeAsync(1000)
  expect(inField).toBe(true)
})

test('leaving SyncR, or text selected: the cursor stays', async () => {
  await openThenClose()
  inFront = false
  vi.advanceTimersByTime(1000)
  expect(inField).toBe(true)
  inFront = true
  selected = true
  await openThenClose()
  vi.advanceTimersByTime(1000)
  expect(inField).toBe(true)
})

test('another keyboard right after, or folding: the cursor stays', async () => {
  await openThenClose()
  resize(411, 480)
  vi.advanceTimersByTime(1000)
  expect(inField).toBe(true)
  resize(750, 800)
  vi.advanceTimersByTime(1000)
  expect(inField).toBe(true)
})
