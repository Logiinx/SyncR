import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { beforeEach, describe, expect, it, vi } from 'vitest'

// "Add to Board" in Android's Share menu: the waiting texts become cards (sharedCards.ts)

type Waiting = { id: string; at: number; text: string; title: string | null }
let waiting: Waiting[] = []
let failRemove = false

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => false,
  invoke: async (command: string, args: { id: string }) => {
    if (command === 'phone_shared_cards') return structuredClone(waiting)
    if (command !== 'phone_shared_card_saved') return null
    // Its file may only go once the card is there
    expect(await db.cards.get(args.id)).toBeTruthy()
    if (failRemove) throw new Error('not removed')
    waiting = waiting.filter((one) => one.id !== args.id)
  },
}))
vi.stubGlobal('window', new EventTarget())

const { db } = await import('../src/db')
const { sharedText, takeSharedCards } = await import('../src/sharedCards')

const share = (id: string, text: string, title: string | null = null) => waiting.push({ id, at: waiting.length, text, title })
const texts = async () => (await db.cards.toArray()).sort((a, b) => a.order - b.order).map((card) => card.text)

describe('the words of the card', () => {
  it('puts the title first, on one line', () => {
    expect(sharedText({ text: 'https://a.fr/x', title: 'A page' })).toBe('A page\nhttps://a.fr/x')
    expect(sharedText({ text: ' https://a.fr/x\n', title: ' A\n page ' })).toBe('A page\nhttps://a.fr/x')
  })

  it('leaves out a title the text already has, or none', () => {
    expect(sharedText({ text: 'A Page - https://a.fr/x', title: 'a page' })).toBe('A Page - https://a.fr/x')
    expect(sharedText({ text: 'A\npage https://a.fr/x', title: 'A page' })).toBe('A\npage https://a.fr/x')
    expect(sharedText({ text: 'milk\n\n  eggs', title: null })).toBe('milk\n\n  eggs')
    expect(sharedText({ text: 'milk', title: '  ' })).toBe('milk')
  })
})

describe('taking the waiting ones', () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    waiting = []
    failRemove = false
    await db.cards.clear()
  })

  it('makes one card each, in order, and none waits after', async () => {
    share('one', 'milk')
    share('two', 'https://a.fr/x', 'A page')
    await takeSharedCards()
    expect(await texts()).toEqual(['milk', 'A page\nhttps://a.fr/x'])
    expect(waiting).toEqual([])
  })

  it('asked for several times at once: still one card each', async () => {
    share('one', 'milk')
    share('two', 'bread')
    await Promise.all([takeSharedCards(), takeSharedCards(), takeSharedCards()])
    expect(await texts()).toEqual(['milk', 'bread'])
  })

  it('a file that stays never makes a second card, nor brings a deleted one back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    failRemove = true
    share('one', 'milk')
    await takeSharedCards()
    expect(waiting).toHaveLength(1)
    await db.cards.update('one', { deleted: true })
    failRemove = false
    await takeSharedCards()
    expect(await db.cards.toArray()).toMatchObject([{ id: 'one', deleted: true }])
    expect(waiting).toEqual([])
  })

  it('one that can’t be saved keeps its file and doesn’t stop the others', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    share('one', 'milk')
    share('two', 'bread')
    const add = vi.spyOn(db.cards, 'add').mockRejectedValueOnce(new Error('disk full'))
    await takeSharedCards()
    expect(await texts()).toEqual(['bread'])
    expect(waiting.map((one) => one.id)).toEqual(['one'])
    add.mockRestore()
    await takeSharedCards()
    expect((await texts()).sort()).toEqual(['bread', 'milk'])
  })
})
