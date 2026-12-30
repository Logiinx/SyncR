import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, test, vi } from 'vitest'

// Whole sync runs: the real sync.ts, dropbox.ts and crypto.ts against a small stand-in for Dropbox
// (files, versions, conditional writes, "what changed since"). The other device is played by hand:
// theirNote() and putJson() write encrypted files straight into the stand-in.

vi.mock('../src/i18n', () => ({
  // Values filled in: dropbox.ts reads Dropbox's reason ("not_found"…) from its own error text
  t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name) => String(values[name])),
  plural: (_: number, one: string) => one,
  capitalize: (text: string) => text,
  currentLanguage: () => 'en',
  locale: () => 'en',
}))
vi.mock('../src/animations', () => ({ animationsOn: () => false }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke: async () => null }))

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, String(value)),
  removeItem: (key: string) => void stored.delete(key),
})
vi.stubGlobal('window', Object.assign(new EventTarget(), {
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
}))

// ---------- The stand-in ----------

interface File { rev: string; data: Uint8Array; modified: string }
let files = new Map<string, File>()
let log: string[] = [] // changed paths, in order: a cursor is a place in it
let revs = 0
// Runs before each request; an answer given here replaces the stand-in's
let before: (endpoint: string, path: string) => Promise<Response | void> = async () => {}
let after: (endpoint: string, path: string) => void = () => {}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const refused = (summary: string) => json({ error_summary: summary }, 409)

function put(path: string, data: Uint8Array) {
  const file = { rev: String(++revs).padStart(9, '0'), data, modified: new Date().toISOString() }
  files.set(path, file)
  log.push(path)
  return file.rev
}
function remove(path: string) {
  if (files.delete(path)) log.push(path)
}
const entry = (path: string) => {
  const file = files.get(path)
  return file ? { '.tag': 'file', path_lower: path, rev: file.rev, server_modified: file.modified } : { '.tag': 'deleted', path_lower: path }
}
type Mode = string | { update: string }
const allowed = (path: string, mode: Mode) =>
  typeof mode === 'string' ? mode === 'overwrite' || !files.has(path) : files.get(path)?.rev === mode.update

const sessions = new Map<string, Uint8Array>()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function answer(endpoint: string, args: any, body: Uint8Array): Response {
  switch (endpoint) {
    case 'files/list_folder/get_latest_cursor': return json({ cursor: String(log.length) })
    case 'files/list_folder': {
      const inside = [...files.keys()].filter((path) => path.startsWith(args.path + '/'))
      if (!inside.length) return refused('path/not_found/')
      return json({ entries: inside.map(entry), cursor: String(log.length), has_more: false })
    }
    case 'files/list_folder/continue':
      return json({ entries: [...new Set(log.slice(Number(args.cursor)))].map(entry), cursor: String(log.length), has_more: false })
    case 'files/get_metadata': return files.has(args.path) ? json(entry(args.path)) : refused('path/not_found/')
    case 'files/download': return files.has(args.path) ? new Response(files.get(args.path)!.data as Uint8Array<ArrayBuffer>) : refused('path/not_found/')
    case 'files/upload': return allowed(args.path, args.mode) ? json({ rev: put(args.path, body) }) : refused('path/conflict/')
    case 'files/delete_v2':
      if (!files.has(args.path)) return refused('path_lookup/not_found/')
      if (args.parent_rev && files.get(args.path)!.rev !== args.parent_rev) return refused('path_write/conflict/')
      remove(args.path)
      return json({})
    case 'files/delete_batch':
      for (const { path } of args.entries) remove(path)
      return json({ '.tag': 'complete' })
    case 'files/upload_session/start': {
      const id = `session-${sessions.size}`
      sessions.set(id, body)
      return json({ session_id: id })
    }
    case 'files/upload_session/finish_batch_v2':
      return json({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        entries: args.entries.map(({ cursor, commit }: any) =>
          allowed(commit.path, commit.mode)
            ? { '.tag': 'success', rev: put(commit.path, sessions.get(cursor.session_id)!) }
            : { '.tag': 'failure', failure: { '.tag': 'path', path: { '.tag': 'conflict' } } }),
      })
  }
  throw new Error(`Not in the stand-in: ${endpoint}`)
}

vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
  const endpoint = url.replace(/^https:\/\/\w+\.dropboxapi\.com\/2\//, '')
  const headers = init.headers as Record<string, string>
  const args = JSON.parse(headers['Dropbox-API-Arg'] ?? (init.body as string))
  const path = args.path ?? ''
  const other = await before(endpoint, path)
  if (other) return other
  const res = answer(endpoint, args, init.body instanceof Uint8Array ? init.body : new Uint8Array())
  after(endpoint, path) // may throw: written, but the answer never arrives
  return res
})

// ---------- This device and the other one ----------

const { db, deleteNote, registerFlush, saveNoteContent, setCardDeleted } = await import('../src/db')
const { decrypt, encrypt } = await import('../src/crypto')
const { waitForChanges } = await import('../src/dropbox')
const { syncNow } = await import('../src/sync')
const { leaveSync, otherDevices } = await import('../src/devices')
const { isConnected } = await import('../src/dropbox')

const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const note = (id: string, text: string, updatedAt: number) => ({ id, title: null, content: doc(text), text, createdAt: 1, updatedAt })
const card = (id: string, updatedAt = 1000) => ({ id, content: doc(id), text: id, priority: false, order: 1, deleted: false, createdAt: 1, updatedAt })

const putJson = async (path: string, data: unknown) => put(path, await encrypt(key, new TextEncoder().encode(JSON.stringify(data))))
const theirNote = (id: string, text: string, updatedAt: number) => putJson(`/notes/${id}`, { ...note(id, text, updatedAt), device: 'phone' })
const inDropbox = async (path: string) => JSON.parse(new TextDecoder().decode(await decrypt(key, files.get(path)!.data)))
const texts = async () => (await db.notes.toArray()).map((row) => row.text).sort()

// A sync, then again as autoSync.ts does when Dropbox changed meanwhile
async function sync(quiet: string | null = null) {
  for (let tries = 0; ; tries++) {
    try {
      return await syncNow(() => {}, tries ? null : quiet)
    } catch (e) {
      if (tries === 3 || !String(e).includes('changed in Dropbox')) throw e
    }
  }
}

beforeEach(async () => {
  files = new Map()
  log = []
  before = async () => {}
  after = () => {}
  stored.clear()
  stored.set('syncr.dropbox', JSON.stringify({ refreshToken: 'fake', accessToken: 'fake', expiresAt: Date.now() + 1e9 }))
  await Promise.all(db.tables.map((table) => table.clear()))
  await db.keys.put({ name: 'sync', key })
})

// ---------- The rules ----------

describe('notes on two devices', () => {
  test('a new note goes up, theirs comes down', async () => {
    await db.notes.add(note('mine', 'mine', 1000))
    await theirNote('theirs', 'theirs', 1000)
    await sync()
    expect(await texts()).toEqual(['mine', 'theirs'])
    expect((await inDropbox('/notes/mine')).text).toBe('mine')
  })

  test('edited on both: the newest stays, the other becomes a conflict copy', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await db.notes.update('n', { text: 'here', updatedAt: 3000 })
    await theirNote('n', 'there', 2000)
    expect((await sync()).conflicts).toBe(1)
    expect(await texts()).toEqual(['here', 'there'])
    expect((await inDropbox('/notes/n')).text).toBe('here')
  })

  test('deleted here, edited there: the edit wins', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await deleteNote('n')
    await theirNote('n', 'edited there', 2000)
    await sync()
    expect(await texts()).toEqual(['edited there'])
  })

  test('deleted here: gone there too, and stays gone', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await deleteNote('n')
    await sync()
    await sync()
    expect(await texts()).toEqual([])
    expect(files.has('/notes/n')).toBe(false)
    expect(files.has('/deleted/n')).toBe(true)
  })
})

describe('a sync at a bad moment', () => {
  test('typing while their version downloads: neither is lost', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await theirNote('n', 'their edit', 2000)
    // An editor with a key typed during the download, not saved yet
    let typed = false
    const stop = registerFlush(async () => {
      if (!typed) return
      typed = false
      await saveNoteContent('n', doc('my edit'), 'my edit')
    })
    before = async (endpoint) => { if (endpoint === 'files/download') typed = true }
    await sync()
    before = async () => {}
    if (typed) await saveNoteContent('n', doc('my edit'), 'my edit') // its own save, a moment later
    stop()
    await sync()
    expect(await texts()).toEqual(['my edit', 'their edit'])
  })

  test('the other device stopped halfway through deleting a note: it stays deleted here', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await putJson('/deleted/n', { id: 'n', deletedAt: 2000 }) // its marker, but the note's file is still there
    for (let i = 0; i < 3; i++) {
      await sync()
      expect(await texts()).toEqual([])
    }
  })

  test('stopped halfway through deleting, then edited there: the edit still wins', async () => {
    await db.notes.add(note('n', 'first', 1000))
    await sync()
    await deleteNote('n')
    before = async (endpoint, path) => { if (endpoint === 'files/delete_v2' && path === '/notes/n') throw new TypeError('offline') }
    await expect(sync()).rejects.toThrow('offline')
    before = async () => {}
    await theirNote('n', 'edited there', 2000)
    await sync()
    await sync()
    expect(await texts()).toEqual(['edited there'])
    expect(files.has('/deleted/n')).toBe(false)
  })

  // Dropbox saved the note, but the connection died before its answer
  async function loseAnswer(text: string, updatedAt: number) {
    await db.notes.update('n', { text, updatedAt })
    after = (endpoint, path) => { if (endpoint === 'files/upload' && path === '/notes/n') throw new TypeError('offline') }
    await expect(sync()).rejects.toThrow('offline')
    after = () => {}
  }

  test('answer lost, then typed on: no conflict with myself', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await loseAnswer('one two', 2000)
    await db.notes.update('n', { text: 'one two three', updatedAt: 3000 })
    expect((await sync()).conflicts).toBe(0)
    expect(await texts()).toEqual(['one two three'])
    expect((await inDropbox('/notes/n')).text).toBe('one two three')
  })

  test('answer lost, then the next upload fails too: still no conflict with myself', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await loseAnswer('one two', 2000)
    await db.notes.update('n', { text: 'one two three', updatedAt: 3000 })
    before = async (endpoint) => { if (endpoint === 'files/upload') throw new TypeError('offline') }
    await expect(sync()).rejects.toThrow('offline')
    before = async () => {}
    await db.notes.update('n', { text: 'one two three four', updatedAt: 4000 })
    await sync()
    expect(await texts()).toEqual(['one two three four'])
  })

  test('answer lost, then edited there too: still a conflict copy', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await loseAnswer('one two', 2000)
    await db.notes.update('n', { text: 'here', updatedAt: 4000 })
    await theirNote('n', 'there', 3000)
    await sync()
    expect(await texts()).toEqual(['here', 'there'])
  })

  test('answer lost, then deleted: it stays deleted', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await loseAnswer('one two', 2000)
    await deleteNote('n')
    await sync()
    await sync()
    expect(await texts()).toEqual([])
    expect(files.has('/notes/n')).toBe(false)
  })
})

describe('the saved file list missing our own last writes', () => {
  // The step after "green" that adds them failed. Returns the cursor autoSync.ts then waits on
  async function syncWithoutTidy() {
    let sent = false
    before = async (endpoint) => { if (sent && endpoint === 'files/list_folder/continue') throw new TypeError('offline') }
    const { cursor } = await syncNow(() => { sent = true })
    before = async () => {}
    return cursor
  }

  test('nothing missing: the next sync still skips asking Dropbox', async () => {
    await db.notes.add(note('n', 'one', 1000))
    const { cursor } = await sync()
    const asked: string[] = []
    before = async (endpoint) => void asked.push(endpoint)
    await sync(cursor)
    expect(asked).toEqual([])
  })

  test('a card just sent stays on the Board', async () => {
    await db.cards.add(card('old'))
    await sync()
    await db.cards.add(card('new'))
    const cursor = await syncWithoutTidy()
    await sync(cursor)
    expect(await db.cards.count()).toBe(2)
  })

  test('a note just sent, then typed on: no conflict with myself', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await db.notes.update('n', { text: 'one two', updatedAt: 2000 })
    const cursor = await syncWithoutTidy()
    await db.notes.update('n', { text: 'one two three', updatedAt: 3000 })
    await sync(cursor)
    expect(await texts()).toEqual(['one two three'])
  })
})

test('Dropbox forgot where the live listener was: a sync follows, instead of waiting for nothing', async () => {
  before = async () => refused('reset/')
  expect(await waitForChanges('old', new AbortController().signal)).toEqual({ changes: true, backoff: 30 })
})

// Something on the way cuts the wait after exactly 500 s (problem log, 2026-12-30), and the next one
// begins 30 s later. Dropbox adds up to 90 s to the time asked.
test('the live listener asks for an answer before its connection is cut', async () => {
  const asked: number[] = []
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    asked.push(JSON.parse(init.body as string).timeout)
    return json({ changes: false })
  })
  await waitForChanges('any', new AbortController().signal).finally(() => vi.stubGlobal('fetch', real))
  expect(asked[0] + 90).toBeLessThan(500)
})

describe('Board, Games and settings', () => {
  test('one card gone from Dropbox (an old deletion): gone here too', async () => {
    await db.cards.bulkAdd([card('a'), card('b')])
    await sync()
    remove('/cards/a')
    await sync()
    expect((await db.cards.toArray()).map((row) => row.id)).toEqual(['b'])
  })

  test('a card deleted before it was ever sent: Undo still brings it back', async () => {
    await db.cards.add(card('a'))
    await setCardDeleted('a', true)
    await sync()
    expect([...files.keys()].filter((path) => path.startsWith('/cards/'))).toEqual([]) // nothing to tell the others
    await setCardDeleted('a', false)
    await sync()
    expect((await db.cards.get('a'))?.deleted).toBe(false)
    expect((await inDropbox('/cards/a')).deleted).toBe(false)
  })

  test('cards saved, but the answer lost: not all sent again', async () => {
    await db.cards.bulkAdd([card('a'), card('b'), card('c')])
    after = (endpoint) => { if (endpoint === 'files/upload_session/finish_batch_v2') throw new TypeError('offline') }
    await expect(sync()).rejects.toThrow('offline')
    after = () => {}
    const saved = files.get('/cards/a')!.rev
    expect((await sync()).uploaded).toBe(0)
    expect(files.get('/cards/a')!.rev).toBe(saved)
    // An edit after that goes up as usual
    await db.cards.update('a', { text: 'more', updatedAt: 2000 })
    await sync()
    expect((await inDropbox('/cards/a')).text).toBe('more')
  })

  test('another, empty Dropbox: everything is sent there, nothing is removed here', async () => {
    await db.cards.bulkAdd([card('a'), card('b')])
    await db.settings.put({ name: 'color-rules', value: [1], updatedAt: 1000 })
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    files = new Map()
    log = []
    await db.syncListing.clear() // signing in to another account forgets the list (dropbox.ts)
    await db.remoteFiles.clear()
    await sync()
    expect(await db.cards.count()).toBe(2)
    expect([...files.keys()].sort()).toEqual(['/cards/a', '/cards/b', '/notes/n', '/settings/color-rules'])
  })
})

// The other device is writing at the same moment: Dropbox says "too many write operations", try again
describe('Dropbox busy with other writes', () => {
  const busyOnce = (endpoint: string, reply: () => Response) => {
    let asked = 0
    before = async (asks) => { if (asks === endpoint && !asked++) return reply() }
  }

  test('one upload refused: sent again a moment later', async () => {
    await db.notes.add(note('n', 'one', 1000))
    busyOnce('files/upload', () => refused('path/too_many_write_operations/'))
    await syncNow()
    expect(files.has('/notes/n')).toBe(true)
  })

  test('a deletion refused: done a moment later', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    await deleteNote('n')
    busyOnce('files/delete_v2', () => refused('too_many_write_operations/'))
    await syncNow()
    expect(files.has('/notes/n')).toBe(false)
  })

  test('files of a batch refused: only those are sent again', async () => {
    await db.notes.bulkAdd([note('a', 'a', 1000), note('b', 'b', 1000), note('c', 'c', 1000)])
    busyOnce('files/upload_session/finish_batch_v2', () =>
      json({
        entries: [
          { '.tag': 'success', rev: put('/notes/a', sessions.get([...sessions.keys()].at(-3)!)!) },
          { '.tag': 'failure', failure: { '.tag': 'too_many_write_operations' } },
          { '.tag': 'failure', failure: { '.tag': 'path', path: { '.tag': 'too_many_write_operations' } } },
        ],
      }))
    expect((await syncNow()).uploaded).toBe(3)
    expect((await inDropbox('/notes/b')).text).toBe('b')
    expect((await inDropbox('/notes/c')).text).toBe('c')
  })
})

test('the connection dies while many files are sent: the rest is not sent for nothing', async () => {
  await db.notes.bulkAdd(Array.from({ length: 40 }, (_, i) => note(`n${i}`, 'x', 1000)))
  let sent = 0
  before = async (endpoint) => {
    if (endpoint === 'files/upload_session/start' && ++sent === 2) throw new TypeError('offline')
  }
  await expect(syncNow()).rejects.toThrow('offline')
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(sent).toBeLessThan(10)
})

// /devices/<id>: when each device last synced (devices.ts), for Settings → Sync
describe('last sync of each device', () => {
  const MINUTE = 60_000
  const mine = () => [...files.keys()].filter((path) => path.startsWith('/devices/'))
  const writes = () => log.filter((path) => path.startsWith('/devices/')).length
  let now = 0
  beforeEach(() => {
    now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    return () => vi.restoreAllMocks()
  })

  test('sent something: its file says when, encrypted, and the next sync still skips asking Dropbox', async () => {
    await db.notes.add(note('n', 'one', 1000))
    const { cursor } = await sync()
    expect(mine()).toHaveLength(1)
    const [path] = mine()
    expect(path).toBe(path.toLowerCase())
    expect(await inDropbox(path)).toEqual({ id: path.split('/')[2], device: 'browser', syncedAt: now })
    const asked: string[] = []
    before = async (endpoint) => void asked.push(endpoint)
    await sync(cursor)
    expect(asked).toEqual([])
  })

  test('many changes in a row: once a minute at most', async () => {
    for (let i = 0; i < 5; i++) {
      await db.notes.add(note(`n${i}`, 'one', 1000 + i))
      await sync()
    }
    expect(writes()).toBe(1)
    now += MINUTE
    await db.notes.add(note('later', 'one', 5000))
    await sync()
    expect(writes()).toBe(2)
  })

  test('nothing sent or received: once an hour at most', async () => {
    await sync()
    expect(writes()).toBe(1)
    now += 59 * MINUTE
    await sync()
    expect(writes()).toBe(1)
    now += MINUTE
    await sync()
    expect(writes()).toBe(2)
  })

  test('the other device noting its time: no answer to it, and no news to show', async () => {
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    now += 5 * MINUTE
    await putJson('/devices/other', { id: 'other', device: 'phone', syncedAt: now })
    const news = vi.fn()
    await syncNow(() => {}, null, news)
    expect(writes()).toBe(2) // the first one, and theirs
    expect(news).not.toHaveBeenCalled()
    await theirNote('theirs', 'theirs', 1000)
    await syncNow(() => {}, null, news)
    expect(news).toHaveBeenCalledOnce()
  })

  test('it cannot be written: the sync still works, and the next one tries again', async () => {
    before = async (endpoint, path) => { if (path.startsWith('/devices/')) return new Response('', { status: 500 }) }
    await db.notes.add(note('n', 'one', 1000))
    await sync()
    expect(files.has('/notes/n')).toBe(true)
    expect(writes()).toBe(0)
    before = async () => {}
    await sync()
    expect(writes()).toBe(1)
  })

  test('the list: the others, newest first; not this one, old ones, or files that are not theirs', async () => {
    const day = 24 * 60 * MINUTE
    await sync()
    await putJson('/devices/old', { id: 'old', device: 'phone', syncedAt: now - 31 * day })
    await putJson('/devices/pc', { id: 'pc', device: 'PC', syncedAt: now - day })
    await putJson('/devices/phone', { id: 'phone', device: 'phone', syncedAt: now - MINUTE })
    await putJson('/devices/copied', { id: 'phone', device: 'phone', syncedAt: now })
    put('/devices/broken', new Uint8Array([1, 2, 3]))
    expect(await otherDevices()).toEqual([
      { id: 'phone', device: 'phone', syncedAt: now - MINUTE },
      { id: 'pc', device: 'PC', syncedAt: now - day },
    ])
  })

  test('disconnected: its own file goes, the others stay, and it is signed out', async () => {
    await putJson('/devices/other', { id: 'other', device: 'phone', syncedAt: now })
    await sync()
    expect(mine()).toHaveLength(2)
    await leaveSync()
    expect(mine()).toEqual(['/devices/other'])
    expect(isConnected()).toBe(false)
  })

  test('disconnected while offline: signed out all the same', async () => {
    await sync()
    before = async () => { throw new TypeError('Failed to fetch') }
    await leaveSync()
    expect(isConnected()).toBe(false)
    expect(mine()).toHaveLength(1)
  })
})
