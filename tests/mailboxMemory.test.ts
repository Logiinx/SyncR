import { expect, test, vi } from 'vitest'

// The Mail tab's list (mailbox.ts) keeps each mail's sender, subject… in memory so it isn't asked
// again, but only the 500 most recently listed (cache check-up, 2026-12-16): the PC app runs for
// weeks. Mails still in the list are never asked again; ones that left it long ago are.

const env = vi.hoisted(() => ({
  ids: [] as string[], // what Gmail lists now
  fetched: [] as string[], // every mail asked for
}))

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/platform', () => ({ isPcApp: () => true }))
vi.mock('../src/gmail', () => ({
  loadAccounts: () => [{ email: 'a@x', enabled: true }],
  gmailApi: async () => ({ messages: env.ids.map((id) => ({ id })) }),
  gmailErrorPasses: () => false,
  gmailErrorText: () => 'failed',
  errorDetails: () => '',
}))
vi.mock('../src/mailAlerts', () => ({
  QUERY: 'is:unread',
  fetchAlert: async (account: string, id: string) => {
    env.fetched.push(id)
    return { key: id, account, id, threadId: id, from: '', subject: '', snippet: '', date: 1 }
  },
}))

;(globalThis as { window?: unknown }).window ??= globalThis

const { refreshMailbox } = await import('../src/mailbox')

// One load where Gmail lists these mails; returns the ones that had to be asked for
async function load(ids: string[]) {
  env.ids = ids
  env.fetched = []
  await refreshMailbox()
  return env.fetched
}

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => `m${from + i}`)

test('mails still listed are never asked again, old ones that left are', async () => {
  const kept = range(0, 20) // listed every time (e.g. old unread mail)
  expect(await load(kept)).toHaveLength(20)
  // 30 new mails per load, 20 loads: 600 different mails, more than are kept
  for (let round = 1; round <= 20; round++) {
    expect(await load([...kept, ...range(round * 1000, 30)])).toHaveLength(30)
  }
  expect(await load(kept)).toEqual([]) // still known
  expect(await load(range(1000, 30))).toHaveLength(30) // the first new ones were dropped
  expect(await load(range(20_000, 30))).toEqual([]) // the latest ones are still known
})
