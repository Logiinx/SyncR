import { beforeEach, expect, it, vi } from 'vitest'

// The quick settings tiles' links (purifierTile.ts): each opens its page once

let starting: string[] | null = null
let opened: (urls: string[]) => void = () => {}
const saved = new Map<string, string>()

vi.mock('../src/platform', () => ({ isAndroidApp: () => true }))
vi.mock('@tauri-apps/plugin-deep-link', () => ({
  getCurrent: async () => starting,
  onOpenUrl: async (take: (urls: string[]) => void) => {
    opened = take
    return () => {}
  },
}))
vi.stubGlobal('localStorage', { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) })

const { onTileOpen } = await import('../src/purifierTile')

const link = (to: string, at: number) => `syncr-tile://${to}?at=${at}`
// SyncR's page starts, with this link as the one that opened it
async function start(url: string | null) {
  starting = url ? [url] : null
  const to: string[] = []
  onTileOpen((target) => to.push(target))
  await new Promise((done) => setTimeout(done))
  return to
}

beforeEach(() => saved.clear())

it('opens the page of the tile, once', async () => {
  const at = Date.now() - 1000
  expect(await start(link('purifier', at))).toEqual(['purifier'])
  expect(await start(link('purifier', at))).toEqual([]) // reloaded
})

it('leaves an old starting link alone after a newer one', async () => {
  const at = Date.now() - 1000
  const to = await start(link('purifier', at))
  opened([link('pc', at + 500)])
  expect(to).toEqual(['purifier', 'pc'])
  expect(await start(link('purifier', at))).toEqual([]) // Android brought SyncR back
})

it('works again after a clock that was ahead', async () => {
  expect(await start(link('pc', Date.now() + 1e9))).toEqual(['pc'])
  expect(await start(link('purifier', Date.now()))).toEqual(['purifier'])
})

it('ignores other links', async () => {
  expect(await start('syncr://signin?code=1')).toEqual([])
  expect(await start(link('elsewhere', Date.now()))).toEqual([])
})
