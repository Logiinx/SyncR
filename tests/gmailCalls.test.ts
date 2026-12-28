import { beforeEach, expect, test, vi } from 'vitest'

// Gmail calls (gmail.ts): one sign-in renewal for calls made together, and a download cut halfway
// counts as "no connection", like a request that never got an answer.

const env = vi.hoisted(() => ({ renewals: 0, cut: false, cache: '' }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/signIn', () => ({}))
vi.mock('../src/secrets', () => ({
  GMAIL_SECRET: 'gmail',
  getSecret: () => JSON.stringify([{ email: 'a@x', refreshToken: 'r', color: 'blue', enabled: true }]),
  setSecret: async () => {},
}))
vi.mock('../src/google', () => ({
  tokenRequest: async () => {
    env.renewals++
    await new Promise((resolve) => setTimeout(resolve, 5))
    return new Response(JSON.stringify({ access_token: `t${env.renewals}`, expires_in: 3600 }))
  },
}))
vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
  env.cache = init.cache ?? ''
  if (!env.cut) return new Response('{}')
  return new Response(new ReadableStream({ start: (c) => c.error(new DOMException('signal timed out', 'TimeoutError')) }))
})

let gmail: typeof import('../src/gmail')
beforeEach(async () => {
  vi.resetModules()
  Object.assign(env, { renewals: 0, cut: false })
  gmail = await import('../src/gmail')
})

test('calls made together share one renewal', async () => {
  await Promise.all([1, 2, 3, 4, 5].map(() => gmail.gmailApi('a@x', 'messages')))
  expect(env.renewals).toBe(1)
})

test('a download cut halfway: no connection, can be tried again', async () => {
  env.cut = true
  const error = await gmail.gmailApi('a@x', 'messages/1/attachments/2').catch((e) => e)
  expect(gmail.gmailErrorText(error)).toBe('No connection to Gmail (offline?)')
  expect(gmail.gmailErrorPasses(error)).toBe(true)
})

// With no-store on what sends something, the browser asks Google's permission before every request,
// and WebView2 sometimes cancels the one that follows
test('emails read are never stored, what is sent has no such setting', async () => {
  await gmail.gmailApi('a@x', 'messages')
  expect(env.cache).toBe('no-store')
  await gmail.gmailApi('a@x', 'watch', { method: 'POST', body: '{}' })
  expect(env.cache).toBe('default')
})
