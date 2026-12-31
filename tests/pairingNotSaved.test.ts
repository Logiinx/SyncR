import { expect, test, vi } from 'vitest'

// A pairing that doesn't get to the disk (phoneLink.ts savePairing). On the phone the link's
// keeper didn't take it, so Settings must not show it as paired: the one before comes back. On
// the PC the link works until SyncR closes, so it stays, and a notice says it wasn't kept.

const env = vi.hoisted(() => ({
  android: false,
  notices: [] as { text: string; kind: string }[],
  handlers: new Map<string, (event: { payload: unknown }) => unknown>(),
}))

vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => !env.android, isAndroidApp: () => env.android }))
vi.mock('../src/phoneNotices', () => ({ startPhoneNotices: async () => {} }))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command === 'phone_save_pairing') throw new Error('Keystore refused')
    return undefined
  },
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => unknown) => {
    env.handlers.set(name, handler)
    return () => {}
  },
}))
vi.mock('../src/secrets', () => ({
  PHONE_LINK_SECRET: 'phone-link',
  getSecret: () => null,
  setSecret: async () => false, // Windows refused
}))
vi.stubGlobal('window', {
  dispatchEvent: (event: { detail: string }) => env.notices.push(event.detail),
  setInterval: () => 0,
  clearInterval: () => {},
})
vi.stubGlobal('CustomEvent', class { constructor(public type: string, public init: { detail: string }) {} get detail() { return this.init.detail } })
vi.spyOn(console, 'error').mockImplementation(() => {})

const { savePairing, startPhoneLink, usePairing } = await import('../src/phoneLink')

test('PC: an unsaved pairing stays for now, and a notice says so', async () => {
  await startPhoneLink()
  await env.handlers.get('phone-paired')!({ payload: { key: 'new', name: 'Fold' } })
  expect(usePairing()).toEqual({ key: 'new', name: 'Fold' })
  expect(env.notices).toEqual([{ text: "Paired for now, but Windows couldn’t store the pairing: pair the phone again after the next start.", kind: 'error' }])
})

test('phone: an unsaved pairing goes back to the one before', async () => {
  env.android = true
  const before = usePairing()
  expect(await savePairing({ key: 'other', name: 'Desk', address: '192.168.1.20:47613' })).toBe(false)
  expect(usePairing()).toBe(before)
})
