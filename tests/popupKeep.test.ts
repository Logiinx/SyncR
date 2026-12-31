import { beforeEach, expect, test, vi } from 'vitest'

// The PC's pop-up window opens and closes with what there is to show (popupWindow.ts keepPopup). Windows
// takes a moment to close one, after its last card has folded: something new just then must still get its
// pop-up. Stand-in for Tauri's windows.

const env = vi.hoisted(() => ({ windows: new Map<string, object>(), created: 0 }))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const FOLDED = 300 // LAST_CARD_MS in popupWindow.ts

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    static async getByLabel(label: string) {
      await new Promise((resolve) => setTimeout(resolve, 2))
      return env.windows.get(label) ?? null
    }
    label: string
    constructor(label: string) {
      this.label = label
      env.created++
      env.windows.set(label, this)
    }
    once(event: string, run: () => void) {
      if (event === 'tauri://created') setTimeout(run, 5)
    }
    async destroy() {
      setTimeout(() => env.windows.delete(this.label), 30) // asked, not closed yet
    }
  },
}))
vi.mock('@tauri-apps/api/window', () => ({ primaryMonitor: async () => null, availableMonitors: async () => [], currentMonitor: async () => null, getCurrentWindow: () => ({}) }))
vi.mock('@tauri-apps/api/event', () => ({ emit: () => {}, listen: async () => () => {} }))
vi.mock('../src/desktop', () => ({ loadBackground: () => ({ popupCorner: 'bottom-right' }), phoneOwnWindow: () => true, screenChoice: () => ({ screen: null }) }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
for (const file of ['dueReminders', 'mailAlerts', 'mouseBattery', 'filterAlert', 'db', 'videoAlerts', 'videoPlayer', 'videoQueue', 'queuedNote', 'videoPaste']) {
  vi.doMock(`../src/${file}`, () => ({}))
}
vi.doMock('../src/video', () => ({ VIDEO_TAB: 'video' }))

const { keepPopup } = await import('../src/popupWindow')
const keep = (wanted: boolean) => keepPopup('phone', wanted, () => {})
const isOpen = () => env.windows.has('phone-popup')

beforeEach(async () => {
  keep(false)
  await wait(FOLDED + 100)
  env.created = 0
})

test('opens, then closes', async () => {
  keep(true)
  await wait(60)
  expect(isOpen()).toBe(true)
  keep(false)
  await wait(FOLDED - 100)
  expect(isOpen(), 'its last card is folding').toBe(true)
  await wait(200)
  expect(isOpen()).toBe(false)
})

test('something new while it closes: it opens again', async () => {
  for (const pause of [0, 10, FOLDED - 5, FOLDED, FOLDED + 3, FOLDED + 10, FOLDED + 25, FOLDED + 40]) {
    keep(true)
    await wait(60)
    keep(false)
    await wait(pause)
    keep(true)
    await wait(150)
    // A busy PC stretches each small wait: later is fine, never isn't
    for (let i = 0; i < 40 && !isOpen(); i++) await wait(50)
    expect(isOpen(), `after ${pause} ms`).toBe(true)
  }
})

test('gone again before it opened: none left', async () => {
  keep(true)
  await wait(60)
  keep(false)
  await wait(10)
  keep(true)
  keep(false)
  await wait(FOLDED + 200)
  expect(isOpen()).toBe(false)
})
