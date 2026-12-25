import { beforeEach, expect, test, vi } from 'vitest'

// The sign-ins (google.ts, gmail.ts, vesync.ts) when the user signs out or in again while an
// answer for the old sign-in is still on its way: that late answer must change nothing. And
// coming back from Google's page to the web version. The servers are stand-ins: each request
// waits until the test answers it.

type Ask = { path: string; body: Record<string, unknown>; answer: (value: unknown, status?: number) => void }
const env = vi.hoisted(() => ({
  secrets: new Map<string, string>(),
  asks: [] as unknown[],
}))
const asks = env.asks as Ask[]

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => false, isAndroidApp: () => false }))
vi.mock('../src/db', () => ({ db: { events: { clear: async () => {} } } }))
vi.mock('../src/secrets', () => ({
  GOOGLE_SECRET: 'google',
  GMAIL_SECRET: 'gmail',
  VESYNC_SECRET: 'vesync',
  getSecret: (key: string) => env.secrets.get(key) ?? null,
  setSecret: async (key: string, value: string | null) => {
    if (value === null) env.secrets.delete(key)
    else env.secrets.set(key, value)
    return true
  },
}))
vi.mock('../src/igdb', () => ({
  igdbProxyFetch: (path: string, body: string) =>
    new Promise((resolve) => {
      env.asks.push({ path, body: JSON.parse(body), answer: (value: unknown, status = 200) => resolve(new Response(JSON.stringify(value), { status })) })
    }),
}))
vi.mock('@tauri-apps/plugin-deep-link', () => ({}))
vi.mock('@tauri-apps/plugin-opener', () => ({}))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true,
  invoke: (_command: string, { path, body }: { path: string; body: Record<string, unknown> }) =>
    new Promise((resolve) => {
      env.asks.push({ path, body, answer: resolve })
    }),
}))

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
})
vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {}, removeEventListener: () => {} })
const page = { href: 'http://localhost:5173/', origin: 'http://localhost:5173', hostname: 'localhost' }
vi.stubGlobal('location', page)
vi.stubGlobal('history', { replaceState: (_: unknown, __: string, url: string) => void (page.href = url) })
const direct: string[] = [] // asked without the proxy
vi.stubGlobal('fetch', async (url: string) => (direct.push(url), new Response('{}')))

const google = await import('../src/google')
const gmail = await import('../src/gmail')
const vesync = await import('../src/vesync')

const settle = () => new Promise((done) => setTimeout(done, 5))
const store = (key: string, value: unknown) => env.secrets.set(key, JSON.stringify(value))
const stored = (key: string) => JSON.parse(env.secrets.get(key) ?? 'null')
const quiet = (promise: Promise<unknown>) => promise.catch((error: Error) => error)

beforeEach(() => {
  env.secrets.clear()
  storage.clear()
  asks.length = 0
  direct.length = 0
  page.href = 'http://localhost:5173/'
})

test('web version: coming back from Google finishes the sign-in', async () => {
  storage.set('syncr.google.verifier', 'v')
  storage.set('syncr.google.state', 'google-abc')
  page.href = 'http://localhost:5173/?state=google-abc&code=c1&scope=https://www.googleapis.com/auth/calendar.events'
  const result = google.finishConnect()
  await settle()
  expect(page.href).toBe('http://localhost:5173/') // the code leaves the address
  expect(asks[0]?.body).toMatchObject({ code: 'c1', code_verifier: 'v' })
  const claims = btoa(JSON.stringify({ name: 'Test' }))
  asks[0].answer({ refresh_token: 'new', access_token: 'a', expires_in: 3600, id_token: `x.${claims}.x` })
  expect(await result).toMatchObject({ ok: true })
  expect(stored('google')).toMatchObject({ refreshToken: 'new', name: 'Test' })
})

test('Calendar: a renewal finishing after Disconnect does not sign in again', async () => {
  store('google', { refreshToken: 'old' })
  const call = quiet(google.calendarApi('x'))
  await settle()
  google.disconnect()
  asks[0].answer({ access_token: 'late', expires_in: 3600 })
  await call
  expect(google.isConnected()).toBe(false)
})

test('Calendar: Disconnect signs out this device only, Google is told nothing', async () => {
  store('google', { refreshToken: 'old' })
  store('gmail', [{ email: 'a@example.test', refreshToken: 'mail' }])
  google.disconnect()
  expect(google.isConnected()).toBe(false)
  expect(stored('gmail')).toHaveLength(1)
  expect(direct).toEqual([])
})

test('Calendar: the old sign-in refused late leaves the new one alone', async () => {
  store('google', { refreshToken: 'old' })
  const call = quiet(google.calendarApi('x'))
  await settle()
  store('google', { refreshToken: 'new' })
  asks[0].answer({ error: 'invalid_grant' }, 400)
  await call
  expect(stored('google')).toEqual({ refreshToken: 'new' })
})

test('Calendar: a refused sign-in signs out, a renewed one is kept', async () => {
  store('google', { refreshToken: 'r', name: 'N' })
  const renewed = google.calendarApi('x')
  await settle()
  asks[0].answer({ access_token: 'a', expires_in: 3600 })
  await renewed
  expect(stored('google')).toMatchObject({ refreshToken: 'r', name: 'N', accessToken: 'a' })
  store('google', { refreshToken: 'r' })
  const refused = quiet(google.calendarApi('x'))
  await settle()
  asks[1].answer({ error: 'invalid_grant' }, 400)
  await refused
  expect(google.isConnected()).toBe(false)
})

const account = (refreshToken: string) => ({ email: 'a@x', refreshToken, color: 'blue', enabled: true })

test('Gmail: the old sign-in refused late leaves the new one alone', async () => {
  store('gmail', [account('old')])
  const call = quiet(gmail.gmailApi('a@x', 'profile'))
  await settle()
  store('gmail', [account('new')])
  asks[0].answer({ error: 'invalid_grant' }, 400)
  await settle()
  expect(stored('gmail')).toEqual([account('new')])
  // The call goes on with the new one
  expect(asks[1].body).toEqual({ refresh_token: 'new' })
  asks[1].answer({ access_token: 'a', expires_in: 0 })
  expect(await call).toEqual({})
  // Without a new sign-in, the refusal counts
  const again = quiet(gmail.gmailApi('a@x', 'profile'))
  await settle()
  asks[2].answer({ error: 'invalid_grant' }, 400)
  await again
  expect(stored('gmail')[0].expired).toBe(true)
})

test('Gmail: an account removed during a renewal stays removed', async () => {
  store('gmail', [account('old')])
  const call = quiet(gmail.gmailApi('a@x', 'profile'))
  await settle()
  gmail.removeAccount('a@x')
  asks[0].answer({ access_token: 'late', expires_in: 3600 })
  expect(await call).toMatchObject({ signedOut: true })
  expect(stored('gmail')).toEqual([])
})

const purifier = { cid: 'c', configModule: 'm', type: 'Core300S', name: 'Bedroom' }
const vesyncAccount = (token: string | null, found: unknown = purifier) =>
  ({ email: 'a@x', token, accountID: '1', countryCode: 'FR', region: 'EU', terminalId: '2abcdef', purifier: found })

test('VeSync: looking for the purifier does not undo a Sign out', async () => {
  store('vesync', vesyncAccount('t', null))
  const call = quiet(vesync.refreshPurifier())
  await settle()
  vesync.signOut()
  asks[0].answer({ code: 0, result: { list: [{ cid: 'c', deviceType: 'Core300S' }] } })
  await call
  expect(stored('vesync')).toBe(null)
})

test('VeSync: the old token refused late leaves the new one alone', async () => {
  store('vesync', vesyncAccount('old'))
  const call = quiet(vesync.setPower(true))
  await settle()
  store('vesync', vesyncAccount('new'))
  asks[0].answer({ code: -11001000 })
  await call
  expect(stored('vesync').token).toBe('new')
  // The token in use refused: signed out, the email kept
  const again = quiet(vesync.setPower(true))
  await settle()
  asks[1].answer({ code: -11001000 })
  await again
  expect(stored('vesync')).toMatchObject({ email: 'a@x', token: null })
})
