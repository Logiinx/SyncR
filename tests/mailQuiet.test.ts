import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

// An account whose alerts are off (Settings → Mail, the bell; mailAlerts.ts): its new mail
// never makes a pop-up card, and counts as missed (Mail tab) instead. Gmail, localStorage and
// the stored accounts are replaced by small in-memory stand-ins.

const env = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  raw: new Map<string, string>(),
  accounts: [] as { email: string; enabled: boolean; alerts?: boolean }[],
  unread: {} as Record<string, string[]>, // account → unread message ids
  changed: true, // whether the mailbox changed since the last check
  sentAgo: 0, // ms: when the new mail came
  refuse: 0, // the HTTP status Gmail refuses changes with (0: takes them)
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (env.store.has(key) ? env.store.get(key) : fallback),
  write: (key: string, value: unknown) => env.store.set(key, value),
}))
vi.mock('../src/sealing', () => ({ currentSealKey: () => null, openString: (s: string) => s, sealString: (s: string) => s }))
vi.mock('../src/safeSenders', () => ({ senderAddress: (s: string) => s }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => env.accounts.map((a) => ({ ...a, refreshToken: '', color: 'blue' })),
  gmailApi: async (email: string, path: string, init?: { method?: string }) => {
    if (init?.method === 'POST' && env.refuse) throw Object.assign(new Error('refused'), { status: env.refuse })
    if (path.startsWith('history')) return { history: env.changed ? [{}] : [], historyId: '2' }
    if (path === 'profile') return { historyId: '1' }
    if (path.startsWith('messages?')) return { messages: (env.unread[email] ?? []).map((id) => ({ id, threadId: id })) }
    return { threadId: 't', payload: { headers: [] }, snippet: '', internalDate: String(Date.now() - env.sentAgo) }
  },
}))
vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} })
vi.stubGlobal('localStorage', {
  getItem: (key: string) => env.raw.get(key) ?? null,
  setItem: (key: string, value: string) => env.raw.set(key, value),
})
vi.stubGlobal('DOMParser', class {
  parseFromString(text: string) {
    return { documentElement: { textContent: text } }
  }
})
// Without a seal key (phone, browser, here) cards are stored like the rest (localState)
const cards = () => ((env.store.get('syncr.gmail.alerts') as { key: string }[] | undefined) ?? []).map((a) => a.key)
const missed = () => (env.store.get('syncr.gmail.missed') as string[] | undefined) ?? []

type Mail = typeof import('../src/mailAlerts')
let mail: Mail

beforeEach(async () => {
  vi.useFakeTimers() // the re-checks after a change without new mail wait on it
  vi.resetModules()
  env.store.clear()
  env.raw.clear()
  env.changed = true
  env.sentAgo = 0
  env.refuse = 0
  env.accounts = [{ email: 'loud@x', enabled: true }, { email: 'quiet@x', enabled: true, alerts: false }]
  env.unread = {}
  // Both checked once before, with nothing unread then
  env.store.set('syncr.gmail.seen', { 'loud@x': [], 'quiet@x': [] })
  mail = await import('../src/mailAlerts')
})
afterEach(() => vi.useRealTimers())

test('a mail noticed late is said to the problem log, not one that came while the PC slept', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  env.changed = false
  for (let minute = 0; minute < 3; minute++) {
    await mail.checkMail()
    vi.setSystemTime(Date.now() + 60_000)
  }
  env.changed = true
  env.sentAgo = 45_000
  env.unread = { 'loud@x': ['a'] }
  await mail.checkMail()
  expect(said.mock.calls).toEqual([['New mail noticed after 45 s']])
  vi.setSystemTime(Date.now() + 3600_000) // asleep
  env.sentAgo = 1800_000
  env.unread = { 'loud@x': ['a', 'b'] }
  await mail.checkMail()
  expect(cards()).toEqual(['mail:loud@x:b', 'mail:loud@x:a'])
  expect(said).toHaveBeenCalledTimes(1)
  said.mockRestore()
})

describe('alerts off for an account', () => {
  test('its new mail is missed, not a card; the other account still pops up', async () => {
    env.unread = { 'loud@x': ['a'], 'quiet@x': ['b'] }
    await mail.checkMail()
    expect(cards()).toEqual(['mail:loud@x:a'])
    expect(missed()).toEqual(['mail:quiet@x:b'])
  })

  test('turned off later: its cards go to missed, a card open to read stays', async () => {
    env.accounts[1].alerts = true
    env.unread = { 'quiet@x': ['b', 'c'] }
    await mail.checkMail()
    expect(cards().sort()).toEqual(['mail:quiet@x:b', 'mail:quiet@x:c'])
    await mail.runMailAction('mail:quiet@x:c', 'mail-opened')
    env.accounts[1].alerts = false
    env.changed = false // turning the bell off checks again (gmail-change), nothing new in Gmail
    await mail.checkMail()
    expect(cards()).toEqual(['mail:quiet@x:c'])
    expect(missed()).toEqual(['mail:quiet@x:b'])
  })

  test('back on: only mail arriving from then pops up', async () => {
    env.unread = { 'quiet@x': ['b'] }
    await mail.checkMail()
    env.accounts[1].alerts = undefined
    env.unread = { 'quiet@x': ['b', 'd'] }
    await mail.checkMail()
    expect(cards()).toEqual(['mail:quiet@x:d'])
    expect(missed()).toEqual(['mail:quiet@x:b'])
  })

  test('its missed mark goes once the mail is read anywhere', async () => {
    env.unread = { 'quiet@x': ['b'] }
    await mail.checkMail()
    env.unread = { 'quiet@x': [] }
    await mail.checkMail()
    expect(missed()).toEqual([])
  })
})

// A card goes at once; if Gmail refuses its button's change, the mail must not get lost
describe('a change Gmail refuses', () => {
  const card = 'mail:loud@x:a'
  beforeEach(async () => {
    env.unread = { 'loud@x': ['a'] }
    await mail.checkMail()
    expect(cards()).toEqual([card])
  })

  test.each(['mail-read', 'mail-delete', 'mail-archive'] as const)('%s from a card: the mail is missed', async (action) => {
    env.refuse = 500
    await expect(mail.runMailAction(card, action)).rejects.toThrow()
    expect(cards()).toEqual([])
    expect(missed()).toEqual([card])
  })

  test('taken by Gmail, gone from Gmail, or already opened to read: not missed', async () => {
    await mail.runMailAction(card, 'mail-read')
    expect(missed()).toEqual([])
    env.unread = { 'loud@x': ['a', 'b', 'c'] }
    await mail.checkMail()
    env.refuse = 404
    await expect(mail.runMailAction('mail:loud@x:b', 'mail-delete')).rejects.toThrow()
    env.refuse = 0
    await mail.runMailAction('mail:loud@x:c', 'mail-opened')
    env.refuse = 500
    await expect(mail.runMailAction('mail:loud@x:c', 'mail-delete')).rejects.toThrow()
    expect(missed()).toEqual([])
  })

  test('from the Mail tab: a missed mail stays missed', async () => {
    const [row] = mail.loadMailAlerts()
    await mail.runMailAction(card, 'mail-keep')
    env.refuse = 500
    await expect(mail.changeMail(row, 'trash')).rejects.toThrow()
    expect(missed()).toEqual([card])
    env.refuse = 0
    await mail.changeMail(row, 'trash')
    expect(missed()).toEqual([])
  })
})

// Gmail may signal a new mail before its search lists it (mailAlerts.ts, HOLD_MS)
describe('a change without new mail yet', () => {
  const historyOf = (email: string) => (env.store.get('syncr.gmail.history') as Record<string, string>)[email]

  test('looks again 5 s later and pops up the mail found then', async () => {
    env.accounts = [{ email: 'loud@x', enabled: true }]
    env.store.set('syncr.gmail.history', { 'loud@x': '1' })
    await mail.checkMail()
    expect(cards()).toEqual([])
    expect(historyOf('loud@x')).toBe('1') // held: the next check still looks
    env.unread = { 'loud@x': ['a'] }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(cards()).toEqual(['mail:loud@x:a'])
    expect(historyOf('loud@x')).toBe('1') // held again: another one may have come with it
    await vi.advanceTimersByTimeAsync(30_000)
    await mail.checkMail()
    expect(historyOf('loud@x')).toBe('2')
  })

  test('nothing new for 30 s: the history moves on, no endless re-checks', async () => {
    env.accounts = [{ email: 'loud@x', enabled: true }]
    env.store.set('syncr.gmail.history', { 'loud@x': '1' })
    await mail.checkMail()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(historyOf('loud@x')).toBe('1')
    expect(vi.getTimerCount()).toBe(0) // only the first nothing-new check plans re-checks
    await vi.advanceTimersByTimeAsync(15_000)
    await mail.checkMail() // the minute check
    expect(historyOf('loud@x')).toBe('2')
  })

  test('the Mail tab reloads when the hold starts and when it ends, not at each re-check', async () => {
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const reloads = () => dispatch.mock.calls.filter(([event]) => event.type === 'mailbox-change').length
    env.accounts = [{ email: 'loud@x', enabled: true }]
    env.store.set('syncr.gmail.history', { 'loud@x': '1' })
    await mail.checkMail()
    expect(reloads()).toBe(1)
    await vi.advanceTimersByTimeAsync(15_000) // both re-checks: the same change, still held
    expect(reloads()).toBe(1)
    await vi.advanceTimersByTimeAsync(15_000)
    await mail.checkMail() // the minute check ends the hold
    expect(reloads()).toBe(2)
    dispatch.mockRestore()
  })

  test('the very first check of an account holds nothing', async () => {
    env.store.delete('syncr.gmail.seen')
    env.accounts = [{ email: 'loud@x', enabled: true }]
    await mail.checkMail()
    expect(historyOf('loud@x')).toBe('1')
    expect(vi.getTimerCount()).toBe(0)
  })
})
