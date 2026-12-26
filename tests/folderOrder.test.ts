import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { describe, expect, test, vi } from 'vitest'
import fc from 'fast-check'
import type { VideoFolder } from '../src/db'

// Dragging folders in the Video column (step 3d): a level's new order saved without moving any
// other level's (videoSections.ts withLevelOrder), and folders put inside each other on two devices
// at once never making the column go round forever (videoFolders.ts liveFolders)

vi.mock('../src/i18n', () => ({ t: (text: string) => text, textKey: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))

const { inOrder, withLastInside, withLevelOrder } = await import('../src/videoSections')
const { liveFolders } = await import('../src/videoFolders')

const folder = (id: string, parentId: string | null = null): VideoFolder => ({ id, name: id, parentId, channel: null, deleted: false, updatedAt: 1 })

describe('a level put in a new order', () => {
  test('shows in the order dropped', () => {
    const saved = ['a', 'x', 'b', 'y', 'c']
    const next = withLevelOrder(saved, ['c', 'a', 'b'])
    expect(inOrder(next, ['a', 'b', 'c'])).toEqual(['c', 'a', 'b'])
    // The other keys (another level, playlists) keep their places
    expect(next.filter((key) => key === 'x' || key === 'y')).toEqual(['x', 'y'])
    expect(next.indexOf('x')).toBe(1)
    expect(next.indexOf('y')).toBe(3)
  })

  test('folders not saved yet join it', () => {
    expect(inOrder(withLevelOrder([], ['b', 'a']), ['a', 'b'])).toEqual(['b', 'a'])
    expect(inOrder(withLevelOrder(['x', 'a'], ['b', 'a', 'c']), ['a', 'b', 'c'])).toEqual(['b', 'a', 'c'])
  })

  test('any order, any saved list', () => {
    const key = fc.constantFrom('a', 'b', 'c', 'd', 'x', 'y', 'z')
    fc.assert(
      fc.property(fc.uniqueArray(key), fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd'), { minLength: 1 }), (saved, ids) => {
        const next = withLevelOrder(saved, ids)
        expect(inOrder(next, [...ids].sort())).toEqual(ids)
        // Nothing else moves among itself, nothing doubled
        const others = (list: string[]) => list.filter((one) => !ids.includes(one))
        expect(others(next)).toEqual(others(saved))
        expect(new Set(next).size).toBe(next.length)
      }),
    )
  })
})

describe('a folder put last inside another', () => {
  test('last there, and nothing changes place where it was', () => {
    const key = fc.constantFrom('a', 'b', 'c', 'd', 'm', 'n', 'x')
    fc.assert(
      fc.property(fc.uniqueArray(key), fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd'), { minLength: 1 }), fc.uniqueArray(fc.constantFrom('m', 'n')), (saved, leaving, inside) => {
        const next = withLastInside(withLevelOrder(saved, leaving), inside, leaving[0])
        expect(inOrder(next, [...leaving].sort())).toEqual(leaving)
        expect(inOrder(next, [leaving[0], ...inside].sort())).toEqual([...inside, leaving[0]])
        expect(new Set(next).size).toBe(next.length)
      }),
    )
  })
})

describe('folders inside each other', () => {
  test('a loop shows at the top, the rest stays', () => {
    const shown = liveFolders([folder('a', 'b'), folder('b', 'a'), folder('c', 'a'), folder('d')])
    const parent = (id: string) => shown.find((one) => one.id === id)?.parentId
    expect(parent('a')).toBe(null)
    expect(parent('b')).toBe(null)
    expect(parent('c')).toBe('a')
    expect(parent('d')).toBe(null)
  })

  test('a longer loop too', () => {
    const shown = liveFolders([folder('a', 'c'), folder('b', 'a'), folder('c', 'b')])
    expect(shown.map((one) => one.parentId)).toEqual([null, null, null])
  })
})
