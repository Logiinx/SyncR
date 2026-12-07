import { expect, test, vi } from 'vitest'

// The PC's phone pairing (phoneLink.ts): a new pairing arrives ("phone-paired"), and the phone's
// address ("phone-address") arrives while that pairing is still being written to disk. The
// address must be added to the new pairing: adding it to the old one would write the old key
// last, so after a restart the phone would be refused. Secrets are written one after another,
// slowly, like the real ones (secrets.ts encrypts each first); the app's events are fired by hand.

const env = vi.hoisted(() => ({
  memory: null as string | null, // what getSecret answers at once
  disk: null as string | null, // what is written once each write is done
  writes: Promise.resolve(),
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('../src/phoneNotices', () => ({ startPhoneNotices: async () => {} }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => undefined }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    env.handlers.set(name, handler)
    return () => {}
  },
}))
vi.mock('../src/secrets', () => ({
  PHONE_LINK_SECRET: 'phone-link',
  getSecret: () => env.memory,
  setSecret: (_key: string, value: string | null) => {
    env.memory = value
    const saved = env.writes.then(async () => {
      await new Promise((done) => setTimeout(done, 5))
      env.disk = value
      return true
    })
    env.writes = saved.then(() => undefined)
    return saved
  },
}))
vi.stubGlobal('window', { dispatchEvent: () => true, setInterval: () => 0, clearInterval: () => {} })

const { startPhoneLink } = await import('../src/phoneLink')

test('a new address during a new pairing keeps the new key', async () => {
  env.memory = env.disk = JSON.stringify({ key: 'old', name: 'Fold', address: '192.168.1.30' })
  await startPhoneLink()
  env.handlers.get('phone-paired')!({ payload: { key: 'new', name: 'Fold' } })
  env.handlers.get('phone-address')!({ payload: '192.168.1.31' })
  await new Promise((done) => setTimeout(done, 50))
  await env.writes
  expect(JSON.parse(env.disk!)).toEqual({ key: 'new', name: 'Fold', address: '192.168.1.31' })
})
