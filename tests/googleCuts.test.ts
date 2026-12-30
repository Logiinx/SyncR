import { beforeEach, expect, test, vi } from 'vitest'

// A request to Google cut at once while the internet is fine (WebView2 does it now and then, see
// gmail.ts googleApi): reading asks once more, a second later, in Mail and in the calendar. What
// changes something is never sent twice.

const env = vi.hoisted(() => ({ asked: [] as string[], cuts: 0, lasts: 0 }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true, isAndroidApp: () => false }))
vi.mock('../src/invoke', () => ({ invoke: async () => {} }))
vi.mock('../src/db', () => ({ db: {} }))
vi.mock('../src/signIn', () => ({}))
vi.mock('../src/igdb', () => ({ igdbProxyFetch: async () => new Response(JSON.stringify({ access_token: 't', expires_in: 3600 })) }))
vi.mock('../src/secrets', () => ({
  GMAIL_SECRET: 'gmail',
  GOOGLE_SECRET: 'google',
  getSecret: (name: string) => JSON.stringify(name === 'gmail'
    ? [{ email: 'a@x', refreshToken: 'r', color: 'blue', enabled: true }]
    : { refreshToken: 'r', accessToken: 't', expiresAt: Date.now() + 3_600_000 }),
  setSecret: async () => {},
}))
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
  env.asked.push(init.method ?? 'GET')
  if (env.lasts) await new Promise((resolve) => setTimeout(resolve, env.lasts))
  if (env.cuts-- > 0) throw new TypeError('Failed to fetch')
  return new Response('{"ok":true}')
})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.useFakeTimers()

const { gmailApi } = await import('../src/gmail')
const { calendarApi } = await import('../src/google')

const apis = {
  Mail: (init?: RequestInit) => gmailApi('a@x', 'messages', init),
  Calendar: (init?: RequestInit) => calendarApi('calendars/primary/events', init),
}
// Runs it to the end, its waits included. Gives its answer, or its error
async function run(ask: Promise<unknown>) {
  const done = ask.catch((error: unknown) => error)
  await vi.runAllTimersAsync()
  return done
}

beforeEach(() => Object.assign(env, { asked: [], cuts: 0, lasts: 0 }))

for (const [name, api] of Object.entries(apis)) {
  test(`${name}: reading cut once is asked again`, async () => {
    env.cuts = 1
    expect(await run(api())).toEqual({ ok: true })
    expect(env.asked).toEqual(['GET', 'GET'])
  })

  test(`${name}: cut twice, it fails as before (no connection)`, async () => {
    env.cuts = 5
    expect(await run(api())).toMatchObject({ offline: true })
    expect(env.asked).toHaveLength(2)
  })

  test(`${name}: a change is never sent twice`, async () => {
    env.cuts = 1
    expect(await run(api({ method: 'POST', body: '{}' }))).toMatchObject({ offline: true })
    expect(env.asked).toEqual(['POST'])
  })

  test(`${name}: cut after a long wait, not asked again`, async () => {
    Object.assign(env, { cuts: 1, lasts: 20_000 })
    expect(await run(api())).toMatchObject({ offline: true })
    expect(env.asked).toHaveLength(1)
  })

  test(`${name}: the PC says it's offline, not asked again`, async () => {
    vi.stubGlobal('navigator', { onLine: false })
    env.cuts = 1
    expect(await run(api())).toMatchObject({ offline: true })
    expect(env.asked).toHaveLength(1)
    vi.stubGlobal('navigator', { onLine: true })
  })
}
