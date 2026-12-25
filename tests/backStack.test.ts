import { expect, test, vi } from 'vitest'

// The mouse's back button (backStack.ts): closes the newest open thing, and never leaves SyncR's page,
// even pressed twice before the browser has answered the first press.

const page = vi.hoisted(() => ({ states: [null] as unknown[], at: 0, left: false, listeners: [] as ((event: object) => void)[] }))
const go = (by: number) =>
  void setTimeout(() => {
    page.at += by
    if (page.at < 0) page.left = true
    else page.listeners.forEach((listener) => listener({ state: page.states[page.at] }))
  }, 5)
vi.stubGlobal('window', { addEventListener: (_: string, listener: (event: object) => void) => page.listeners.push(listener) })
vi.stubGlobal('history', {
  state: null,
  go,
  back: () => go(-1),
  pushState: (state: unknown) => {
    page.states = [...page.states.slice(0, ++page.at), state]
  },
})

const { goBack, pushBack } = await import('../src/backStack')
const settled = () => new Promise((done) => setTimeout(done, 40))

test('one press closes one thing, newest first', async () => {
  const closed: string[] = []
  pushBack(() => closed.push('window'))
  pushBack(() => closed.push('menu'))
  goBack()
  await settled()
  expect(closed).toEqual(['menu'])
  goBack()
  await settled()
  expect(closed).toEqual(['menu', 'window'])
})

test('quick presses, or nothing open: the page stays', async () => {
  const closed: string[] = []
  goBack()
  pushBack(() => closed.push('window'))
  goBack()
  goBack()
  goBack()
  await settled()
  expect(closed).toEqual(['window'])
  goBack()
  await settled()
  expect(page.left).toBe(false)
})
