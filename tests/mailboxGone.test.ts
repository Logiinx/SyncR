import { beforeEach, expect, test, vi } from 'vitest'

// The Mail tab's list (mailbox.ts): an email deleted between Gmail's list and the question about it
// is left out, the account's others still show. Mail turned off: a failed load isn't tried again.

const env = vi.hoisted(() => ({ gone: '', offline: false, asked: 0 }))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [{ email: 'a@x', enabled: true }],
  gmailApi: async () => {
    env.asked++
    if (env.offline) throw Object.assign(new Error('offline'), { offline: true })
    return { messages: [{ id: '1' }, { id: '2' }] }
  },
  isSignedOut: () => false,
  gmailErrorPasses: (e: { status?: number }) => !e.status,
  gmailErrorText: () => 'failed',
  errorDetails: () => '',
}))
vi.mock('../src/mailAlerts', () => ({
  QUERY: 'is:unread',
  fetchAlert: async (account: string, id: string) => {
    if (id === env.gone) throw Object.assign(new Error('Not Found'), { status: 404 })
    return { key: id, account, id, threadId: id, from: '', subject: '', snippet: '', date: 1 }
  },
}))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useEffect: () => {} }))
vi.useFakeTimers()
vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))

const { refreshMailbox, startMailbox, useMailbox } = await import('../src/mailbox')
beforeEach(() => Object.assign(env, { gone: '', offline: false, asked: 0 }))

test('an email deleted meanwhile is left out, the others show', async () => {
  env.gone = '2'
  await refreshMailbox()
  const { rows, errors } = useMailbox()
  expect(errors).toEqual([])
  expect(rows?.map((row) => row.id)).toEqual(['1'])
})

test('Mail turned off during a load that fails: not asked again', async () => {
  const stop = startMailbox()!
  env.offline = true
  const load = refreshMailbox()
  stop()
  await load
  expect(useMailbox().loading).toBe(false)
  const { asked } = env
  await vi.advanceTimersByTimeAsync(300_000)
  expect(env.asked).toBe(asked)
})
