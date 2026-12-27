import { beforeEach, expect, test, vi } from 'vitest'

// The Mail tab's list (mailbox.ts): a temporary error (Google busy, a dropped connection) shows
// only when the retry fails too (user, 2026-12-15), and meanwhile that account's mails stay listed.
// A signed-out account shows at once. Gmail is replaced by a small in-memory stand-in.

const env = vi.hoisted(() => ({
  fails: {} as Record<string, number | undefined>, // account → the status its requests fail with
  expired: false,
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [
    { email: 'a@x', enabled: true, expired: env.expired },
    { email: 'b@x', enabled: true },
  ],
  gmailApi: async (email: string) => {
    const status = env.fails[email]
    if (status) throw Object.assign(new Error('Gmail failed'), { status })
    return { messages: [{ id: `${email}-1` }] }
  },
  isSignedOut: () => false,
  gmailErrorPasses: (e: { status?: number; signedOut?: boolean }) => !e.signedOut && (e.status ?? 0) >= 500,
  gmailErrorText: () => 'failed',
  errorDetails: () => '',
}))
vi.mock('../src/mailAlerts', () => ({
  QUERY: 'is:unread',
  fetchAlert: async (account: string, id: string) => ({ key: id, account, id, threadId: id, from: '', subject: '', snippet: '', date: 1 }),
}))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useSyncExternalStore: (_: unknown, get: () => unknown) => get(), useEffect: () => {} }))

vi.useFakeTimers()
;(globalThis as { window?: unknown }).window ??= globalThis // its retry timer

const { refreshMailbox, useMailbox } = await import('../src/mailbox')
// The list as the tab sees it (useMailbox without its effect)
const shown = () => {
  const { rows, errors } = useMailbox()
  return { accounts: rows?.map((row) => row.account).sort(), errors: errors.map((error) => error.email) }
}

beforeEach(async () => {
  env.fails = {}
  env.expired = false
  await refreshMailbox() // both accounts load fine
})

test('a passing failure is hidden once, its mails stay; shown when the retry fails too', async () => {
  env.fails['a@x'] = 503
  await refreshMailbox()
  expect(shown()).toEqual({ accounts: ['a@x', 'b@x'], errors: [] })
  await refreshMailbox() // the retry fails too
  expect(shown()).toEqual({ accounts: ['b@x'], errors: ['a@x'] })
  env.fails = {}
  await refreshMailbox()
  expect(shown()).toEqual({ accounts: ['a@x', 'b@x'], errors: [] })
})

test('another account failing for the first time is still hidden', async () => {
  env.fails['a@x'] = 503
  await refreshMailbox()
  await refreshMailbox()
  env.fails['b@x'] = 503
  await refreshMailbox()
  expect(shown().errors).toEqual(['a@x'])
})

test('a signed-out account shows at once', async () => {
  env.expired = true
  await refreshMailbox()
  expect(shown()).toEqual({ accounts: ['b@x'], errors: ['a@x'] })
})
