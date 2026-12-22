import { expect, test, vi } from 'vitest'

// The Queue's order (videoQueue.ts): the last video opened goes first, wherever it was.

const store = new Map<string, unknown>([['syncr.videoQueue', []]])
vi.mock('../src/localState', () => ({
  read: (key: string, fallback: unknown) => (store.has(key) ? structuredClone(store.get(key)) : fallback),
  write: (key: string, value: unknown) => void store.set(key, structuredClone(value)),
}))
vi.mock('../src/videoPositions', () => ({ startedIds: () => [] }))

const { addToQueue, backInQueue, joinedAlone, leaveQueue, placeInQueue, queueNow, queueOpened, queueStarted, replaceInQueue } = await import('../src/videoQueue')
const order = () => (store.get('syncr.videoQueue') as { id: string }[]).map((entry) => entry.id)

test('opened: goes first, also from a spot placed by hand, and keeps how it joined', () => {
  queueStarted('a')
  addToQueue('b')
  addToQueue('c')
  expect(order()).toEqual(['a', 'b', 'c'])
  queueOpened('c')
  expect(order()).toEqual(['c', 'a', 'b'])
  expect(joinedAlone('c')).toBe(false)
  queueOpened('a')
  expect(order()).toEqual(['a', 'c', 'b'])
  expect(joinedAlone('a')).toBe(true)
})

test('opened, not in the Queue yet: joins first, as joined alone', () => {
  queueOpened('d')
  expect(order()[0]).toBe('d')
  expect(joinedAlone('d')).toBe(true)
  expect(order().filter((id) => id === 'd')).toHaveLength(1)
})

test('dragged: before a row, after the last row shown, or at the end; one dragged in joins as added by hand', () => {
  leaveQueue(order())
  for (const id of ['a', 'b', 'c']) addToQueue(id)
  placeInQueue('c', 'a', null)
  expect(order()).toEqual(['c', 'a', 'b'])
  placeInQueue('c', null, 'a')
  expect(order()).toEqual(['a', 'c', 'b'])
  placeInQueue('a', null, null)
  expect(order()).toEqual(['c', 'b', 'a'])
  placeInQueue('e', 'b', null)
  expect(order()).toEqual(['c', 'e', 'b', 'a'])
  expect(joinedAlone('e')).toBe(false)
})

test('undo: back after the one it followed; the episode that took its place goes', () => {
  leaveQueue(order())
  queueStarted('ep1') // joined alone
  for (const id of ['a', 'b', 'c']) addToQueue(id)
  expect(order()).toEqual(['ep1', 'a', 'b', 'c'])
  const before = queueNow()
  leaveQueue(['b', 'c'])
  expect(replaceInQueue('ep1', 'ep2')).toBe(true)
  expect(replaceInQueue('a', 'ep2')).toBe(false) // there already
  addToQueue('d') // meanwhile
  backInQueue(before, ['ep1', 'b', 'c'], ['ep2'])
  expect(order()).toEqual(['ep1', 'a', 'b', 'c', 'd'])
  expect(joinedAlone('ep1')).toBe(true)
  // Twice, or for one that wasn't there: nothing
  backInQueue(before, ['ep1', 'b', 'z'], [])
  expect(order()).toEqual(['ep1', 'a', 'b', 'c', 'd'])
  // The one it followed is gone: after the one before that
  const full = queueNow()
  leaveQueue(['a', 'b'])
  backInQueue(full, ['b'], [])
  expect(order()).toEqual(['ep1', 'b', 'c', 'd'])
})
