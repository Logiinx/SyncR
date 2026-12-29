import 'fake-indexeddb/auto'
import { expect, test, vi } from 'vitest'

// The player's list of saved moments (playerMoments.ts) over the real database: a picture that syncs
// after its note wakes it, though it wasn't there when the list was read

vi.mock('../src/i18n', () => ({ t: (text: string) => text, locale: () => 'en' }))
vi.mock('../src/appearance', () => ({ grayColors: () => ({}) }))
vi.mock('../src/appLock', () => ({ isLocked: () => false, onLockChange: () => {} }))
const sent: { list: { items: { picture: string | null }[] } }[] = []
vi.mock('../src/invoke', () => ({ invoke: async (_: string, args: (typeof sent)[number]) => (sent.push(args), true) }))
// Drawing a picture needs a page
vi.stubGlobal('createImageBitmap', async () => ({ width: 1280, height: 720, close: () => {} }))
vi.stubGlobal('document', {
  createElement: () => ({ getContext: () => ({ drawImage: () => {} }), toDataURL: () => 'data:image/jpeg;base64,x' }),
})

const { db } = await import('../src/db')
const { watchMoments } = await import('../src/playerMoments')

test('the picture shows once it has synced', async () => {
  const moment = { type: 'videoMoment', attrs: { at: 5, image: 'shot', picture: null }, content: [{ type: 'paragraph' }] }
  const content = { type: 'doc', content: [{ type: 'videoMoments', attrs: { video: 'v', title: 'T' }, content: [moment] }] }
  await db.notes.put({ id: 'n', title: 'N', content, text: '', createdAt: 1, updatedAt: 1 } as never)
  watchMoments('v')
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0].list.items[0].picture).toBeNull()
  await db.attachments.put({ id: 'other', blob: new Blob(['x']) } as never)
  await new Promise((done) => setTimeout(done, 50))
  expect(sent).toHaveLength(1)
  await db.attachments.put({ id: 'shot', blob: new Blob(['x']) } as never)
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent[1].list.items[0].picture).toBe('data:image/jpeg;base64,x')
})
