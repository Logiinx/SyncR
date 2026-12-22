import { beforeEach, expect, test, vi } from 'vitest'

// A phone's page: its size, whether the cursor is in a text field, and what listens to its size
const page = { innerWidth: 411, innerHeight: 840 }
let inField = false
let touch = true
let resized = () => {}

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
  inField = false
  touch = true
  resized = () => {}
  resize(411, 840)
  vi.stubGlobal('document', { activeElement: { matches: () => inField } })
  vi.stubGlobal('addEventListener', (_: string, run: () => void) => (resized = run))
})

test('opens and closes with the cursor in a field', async () => {
  const open = await start()
  expect(open()).toBe(false)
  inField = true
  resize(411, 520)
  expect(open()).toBe(true)
  resize(411, 840) // closed with Back: the cursor stays in the field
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
