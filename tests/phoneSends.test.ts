import { beforeEach, expect, test, vi } from 'vitest'

// The rows of files being sent (phoneFiles.ts), from Rust's events.

const env = vi.hoisted(() => ({ android: true, handler: (_event: { payload: unknown }) => {} }))

vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text, plural: (n: number, one: string, many: string) => (n === 1 ? one : many) }))
vi.mock('../src/mailFiles', () => ({ fileSize: String }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/phoneClipboard', () => ({ showFilesNote: () => {} }))
vi.mock('../src/phoneLink', () => ({ currentPairing: () => null, onPairingChange: () => () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => !env.android, isAndroidApp: () => env.android }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => [] }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === 'phone-files') env.handler = handler
    return () => {}
  },
}))

const { closeSend, startPhoneFiles, useSends } = await import('../src/phoneFiles')
const tell = (payload: object) => env.handler({ payload })

beforeEach(async () => {
  await startPhoneFiles()
  for (const row of useSends()) closeSend(row)
})

test('a send from before the page was there, failing: no "0 files" row', () => {
  tell({ id: 1, out: true, what: 'progress', done: 1, total: 2 })
  tell({ id: 1, out: true, what: 'failed', reason: 'lost', name: null })
  expect(useSends()).toEqual([])
})

test('a file that can’t be read when chosen still gets its row', () => {
  tell({ id: 2, out: true, what: 'failed', reason: 'unreadable', name: 'a.txt', paths: ['C:\\a.txt'] })
  expect(useSends()).toMatchObject([{ id: 2, state: 'failed', name: 'a.txt', paths: ['C:\\a.txt'] }])
})

test('a queued send that fails keeps its files', () => {
  tell({ id: 3, out: true, what: 'queued', batch: { files: 1, bytes: 5, items: ['b.txt'], count: 1 } })
  tell({ id: 3, out: true, what: 'failed', reason: 'full', name: null })
  expect(useSends()).toMatchObject([{ id: 3, state: 'failed', reason: 'full', batch: { items: ['b.txt'] } }])
})
