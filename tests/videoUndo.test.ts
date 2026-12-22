import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, expect, test, vi } from 'vitest'

// Undo after Mark as watched, Delete and Start over (video.ts): the videos are as they were, and the
// other devices hear of it.

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false }))
const store = new Map<string, unknown>()
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
  useLocalState: () => [false, () => {}],
}))
vi.mock('../src/videoAlerts', () => ({ addVideoAlerts: () => {}, removeVideoAlerts: () => {} }))
vi.stubGlobal('window', new EventTarget()) // a change saved tells the sync through it

const { clearWatched, markAllWatched, markOpened, setWatched, startOver, videoMarkId } = await import('../src/video')
const { addToQueue, leaveQueue, queuedIds } = await import('../src/videoQueue')
const { resumePosition, savePosition } = await import('../src/videoPositions')
const { db } = await import('../src/db')

const markOf = (id: string) => db.videoMarks.get(videoMarkId(id))
// As synced a while ago
const saved = (id: string, change: object) => db.videoMarks.put({ id: videoMarkId(id), opened: false, watched: false, updatedAt: 100, syncedRev: 'r1', syncedUpdatedAt: 100, ...change })

beforeEach(async () => {
  await db.videoMarks.clear()
  leaveQueue(queuedIds())
})

test('marked as watched, undone: not watched, back in the Queue', async () => {
  for (const id of ['a', 'b', 'c']) addToQueue(id)
  await markOpened('b')
  const undo = await setWatched('b', true)
  expect(queuedIds()).toEqual(['a', 'c'])
  const { updatedAt } = (await markOf('b'))!
  await undo()
  expect(await markOf('b')).toMatchObject({ opened: true, watched: false })
  expect((await markOf('b'))!.watchedAt).toBeUndefined()
  expect((await markOf('b'))!.updatedAt).toBeGreaterThanOrEqual(updatedAt)
  expect(queuedIds()).toEqual(['a', 'b', 'c'])
})

test('Watched cleared, undone: each keeps its place, its day and its Dropbox revision', async () => {
  await saved('old', { watched: true, updatedAt: 100 }) // from before watchedAt
  await saved('new', { watched: true, watchedAt: 200, updatedAt: 300 })
  const undo = await clearWatched(['old', 'new'])
  expect(await markOf('old')).toMatchObject({ cleared: true })
  // Synced meanwhile
  await db.videoMarks.update(videoMarkId('new'), { syncedRev: 'r2' })
  await undo()
  expect(await markOf('old')).toMatchObject({ watched: true, watchedAt: 100, changedAt: 100, syncedRev: 'r1' })
  expect(await markOf('new')).toMatchObject({ watched: true, watchedAt: 200, changedAt: 300, syncedRev: 'r2' })
  for (const id of ['old', 'new']) {
    const mark = (await markOf(id))!
    expect(mark.cleared).toBeFalsy()
    expect(mark.updatedAt).toBeGreaterThan(300) // sent to the other devices
  }
  // Removed and undone again: still its first place. A real change since: its own.
  await (await clearWatched(['new']))()
  expect(await markOf('new')).toMatchObject({ changedAt: 300 })
  await markOpened('new')
  expect((await markOf('new'))!.changedAt).toBeUndefined()
})

test('a video never touched, deleted then undone', async () => {
  const undo = await clearWatched(['x'])
  await undo()
  expect(await markOf('x')).toMatchObject({ opened: false, watched: false })
  expect((await markOf('x'))!.cleared).toBeFalsy()
})

test('several at once, one already watched', async () => {
  await saved('seen', { watched: true, watchedAt: 50 })
  const undo = await markAllWatched(['seen', 'not'])
  await undo()
  expect(await markOf('seen')).toMatchObject({ watched: true, watchedAt: 50 })
  expect(await markOf('not')).toMatchObject({ watched: false })
})

test('Start over, undone: watched again, and where you stopped is back', async () => {
  await saved('one', { watched: true, watchedAt: 50 })
  savePosition('two', { t: 100, length: 1000 })
  savePosition('three', { t: 100, length: 1000 })
  const undo = await startOver(['one', 'two', 'three'])
  expect(await markOf('one')).toMatchObject({ watched: false, watchedAt: 50 })
  expect(resumePosition('two')).toBeNull()
  savePosition('three', { t: 40, length: 1000 }) // played since: its new spot stays
  await undo()
  expect(await markOf('one')).toMatchObject({ watched: true, watchedAt: 50 })
  expect(resumePosition('two')).toMatchObject({ t: 100 })
  expect(resumePosition('three')).toMatchObject({ t: 40 })
})
