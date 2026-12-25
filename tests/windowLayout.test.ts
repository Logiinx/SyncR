import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'

// Rust stands here: what it was sent, and the events it sends
const events = new Map<string, (event: { payload: unknown }) => void>()
const sent: { command: string; config: { apps: { id: string; place: { x: number }; layout: number }[] } }[] = []
vi.mock('@tauri-apps/api/core', () => ({ invoke: async (command: string, args: { config: never }) => void sent.push({ command, config: args.config }) }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, run: never) => void events.set(name, run) }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, sealsLocalData: () => false }))
vi.mock('../src/appearance', () => ({ currentZoom: () => 1 }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text, subscribe: () => {}, capitalize: (text: string) => text, locale: () => 'en' }))
vi.stubGlobal('window', new EventTarget())

const { db } = await import('../src/db')
const { followWindowLayout } = await import('../src/windowLayout')

const place = (x: number) => ({ screen: 'one', x, y: 0, width: 800, height: 600, maximized: false })
const app = (id: string) => ({ id, exe: `${id}.exe`, name: id, title: '', matchTitle: false, exactTitle: false, savedTitle: '', on: true, position: true, size: true, remember: true, place: place(0), icons: {} })
const settle = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms))
const saved = async () => ((await db.settings.get('windowlayout'))!.value as ReturnType<typeof app>[]).map(({ place }) => place.x)

const ids = [...'abcdefgh']
beforeEach(async () => {
  await db.settings.put({ name: 'windowlayout', value: ids.map(app), updatedAt: 1 })
})

// Several "Where I left it" windows closed at almost the same time
test.each([0, 1, 2, 3])('every window that moves is saved, %i ms apart', async (gap) => {
  if (!events.size) followWindowLayout()
  await settle()
  for (const [index, id] of ids.entries()) {
    events.get('window-layout-moved')!({ payload: { id, place: place(index + 1) } })
    if (gap) await settle(gap)
    else await new Promise((resolve) => setImmediate(resolve))
  }
  await settle()
  expect(await saved()).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  // Rust never got an older list after a newer one
  const last = sent.at(-1)!.config.apps.map(({ place }) => place.x)
  expect(last).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
})
