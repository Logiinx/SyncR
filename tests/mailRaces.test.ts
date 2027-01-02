import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// What the user does while a mail check runs (mailAlerts.ts): it asks Gmail for seconds, and must
// not put back what was there when it started. Gmail's answers wait here until let through.

const env = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  mailOn: true,
  unread: [] as string[],
  history: '2',
  sent: [] as string[], // the changes Gmail got, in order
  bodies: [] as string[], // the same, as sent
  cleared: [] as string[], // emails whose notification the phone was asked to clear
  hold: null as null | ((path: string) => Promise<void> | undefined),
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/phoneNotices', () => ({ clearGmailOnPhone: (mail: { key: string }) => env.cleared.push(mail.key) }))
vi.mock('../src/modules', () => ({ moduleOn: () => env.mailOn }))
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => structuredClone(env.store.has(key) ? env.store.get(key) : fallback),
  write: (key: string, value: unknown) => env.store.set(key, structuredClone(value)),
}))
vi.mock('../src/sealing', () => ({ currentSealKey: () => null }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [{ email: 'a@x', enabled: true, refreshToken: '', color: 'blue' }],
  gmailApi: async (_: string, path: string, init?: { method?: string; body?: string }) => {
    const unread = [...env.unread] // as it is when asked
    await env.hold?.(path + (init?.body ?? ''))
    if (init?.method === 'POST') env.bodies.push(init.body ?? path)
    if (init?.method === 'POST') return void env.sent.push(init.body?.includes('add') ? 'unread' : 'read')
    if (path.startsWith('history')) return { history: [{}], historyId: env.history }
    if (path === 'profile') return { historyId: '1' }
    if (path.startsWith('messages?')) return { messages: unread.map((id) => ({ id, threadId: id })) }
    return { threadId: 't', payload: { headers: [] }, snippet: '', internalDate: String(Date.now()) }
  },
}))
vi.stubGlobal('window', { dispatchEvent: () => true })
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
vi.stubGlobal('DOMParser', class {
  parseFromString = (text: string) => ({ documentElement: { textContent: text } })
})

const cards = () => (env.store.get('syncr.gmail.alerts') ?? []) as { key: string; opened?: boolean }[]
const missed = () => (env.store.get('syncr.gmail.missed') ?? []) as string[]
let mail: typeof import('../src/mailAlerts')

// Holds the unread list's answer; the returned function lets it through
function holdList() {
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  env.hold = (path) => (path.startsWith('messages?') ? wait : undefined)
  return go
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  Object.assign(env, { mailOn: true, unread: [], history: '2', sent: [], bodies: [], cleared: [], hold: null })
  env.store.clear()
  env.store.set('syncr.gmail.seen', { 'a@x': [] })
  env.store.set('syncr.gmail.history', { 'a@x': '1' })
  mail = await import('../src/mailAlerts')
})
afterEach(() => vi.useRealTimers())

describe('while a check runs', () => {
  test('Keep unread: the email is missed', async () => {
    env.unread = ['1']
    await mail.checkMail()
    const go = holdList()
    const check = mail.checkMail()
    await mail.runMailAction('mail:a@x:1', 'mail-keep')
    go()
    await check
    expect(cards()).toEqual([])
    expect(missed()).toEqual(['mail:a@x:1'])
  })

  test('Remove from Missed: it stays removed', async () => {
    env.unread = ['1']
    env.store.set('syncr.gmail.missed', ['mail:a@x:1'])
    const go = holdList()
    const check = mail.checkMail()
    await mail.changeMail({ key: 'mail:a@x:1' } as never, 'keep')
    go()
    await check
    expect(missed()).toEqual([])
  })

  test('an email opened to read stays open once it counts as read', async () => {
    env.unread = ['1']
    await mail.checkMail()
    const go = holdList()
    const check = mail.checkMail()
    await mail.runMailAction('mail:a@x:1', 'mail-opened')
    env.unread = []
    go()
    await check
    env.hold = null
    await mail.checkMail()
    expect(cards().map(({ key, opened }) => [key, opened])).toEqual([['mail:a@x:1', true]])
  })

  test('Mail turned off: no card comes, then or later', async () => {
    env.unread = ['1']
    const go = holdList()
    const check = mail.checkMail()
    env.mailOn = false
    mail.mailTurned(false)
    go()
    await check
    expect(cards()).toEqual([])
    env.hold = null
    await mail.checkMail() // a late signal or a planned re-check
    expect(cards()).toEqual([])
  })
})

test('two emails at once, Gmail lists the second one a moment later: both pop up', async () => {
  env.unread = ['1']
  await mail.checkMail()
  expect(cards()).toHaveLength(1)
  env.unread = ['2', '1']
  await vi.advanceTimersByTimeAsync(5_000)
  expect(cards()).toHaveLength(2)
})

test('opened then marked unread at once: Gmail gets them in that order', async () => {
  env.unread = ['1']
  await mail.checkMail()
  let go = () => {}
  const wait = new Promise<void>((resolve) => (go = resolve))
  env.hold = (path) => (path.includes('removeLabelIds') ? wait : undefined) // the first one is slow
  const opened = mail.runMailAction('mail:a@x:1', 'mail-opened')
  const unread = mail.runMailAction('mail:a@x:1', 'mail-unread')
  await vi.advanceTimersByTimeAsync(100)
  go()
  await Promise.all([opened, unread])
  expect(env.sent).toEqual(['read', 'unread'])
})

describe('Gmail’s notification on the phone', () => {
  const KEY = 'mail:a@x:1'
  beforeEach(async () => {
    env.unread = ['1']
    await mail.checkMail()
  })

  test.each([['mail-read', true], ['mail-archive', true], ['mail-delete', true], ['mail-opened', true], ['mail-keep', false], ['mail-fade', false], ['mail-unread', false]] as const)('%s: cleared %s', async (action, cleared) => {
    await mail.runMailAction(KEY, action)
    expect(env.cleared).toEqual(cleared ? [KEY] : [])
  })

  test.each(['read', 'archive', 'trash'] as const)('%s from the Mail tab: cleared', async (change) => {
    await mail.changeMail(mail.loadMailAlerts()[0], change)
    expect(env.cleared).toEqual([KEY])
  })

  test('Gmail refused it: still unread, its notification stays', async () => {
    env.hold = () => Promise.reject(new Error('offline'))
    await expect(mail.runMailAction(KEY, 'mail-read')).rejects.toThrow()
    expect(env.cleared).toEqual([])
  })
})

describe('only Keep unread and Mark as unread leave an email unread', () => {
  const read = '{"removeLabelIds":["UNREAD"]}'
  test.each([
    ['mail-read', [read]],
    ['mail-archive', ['{"removeLabelIds":["INBOX","UNREAD"]}']],
    ['mail-keep', []],
  ] as const)('a new email: %s', async (action, bodies) => {
    env.unread = ['1']
    await mail.checkMail()
    await mail.runMailAction('mail:a@x:1', action)
    expect(env.bodies).toEqual(bodies)
    expect(cards()).toEqual([])
  })

  test('opened, not marked read (offline), then Done: read', async () => {
    env.unread = ['1']
    await mail.checkMail()
    env.hold = () => Promise.reject(new Error('offline'))
    await expect(mail.runMailAction('mail:a@x:1', 'mail-opened')).rejects.toThrow()
    env.hold = null
    await mail.runMailAction('mail:a@x:1', 'mail-close')
    expect(env.bodies).toEqual([read])
    expect(missed()).toEqual([])
  })

  test('opened, deleted elsewhere, then Done: no error', async () => {
    env.unread = ['1']
    await mail.checkMail()
    await mail.runMailAction('mail:a@x:1', 'mail-opened')
    env.hold = () => Promise.reject(Object.assign(new Error('gone'), { status: 404 }))
    await mail.runMailAction('mail:a@x:1', 'mail-close')
    expect(cards()).toEqual([])
  })
})
