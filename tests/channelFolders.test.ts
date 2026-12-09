import 'fake-indexeddb/auto' // an in-memory database in place of the browser's (first, before Dexie loads)
import { describe, expect, test, vi } from 'vitest'
import type { VideoFolder } from '../src/db'

// Old channel sub-folders becoming your own (videoFolders.ts convertedChannelFolders): grouped in a
// 📺 folder named after the channel, nothing lost, the same on two devices, nothing left to do after

vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/localState', () => ({ read: (_key: string, fallback: unknown) => fallback, write: () => {} }))

const { convertedChannelFolders, CHANNEL_EMOJI, liveFolders } = await import('../src/videoFolders')

const folder = (id: string, more: Partial<VideoFolder> = {}): VideoFolder => ({ id, name: id, parentId: null, channel: null, deleted: false, updatedAt: 1, ...more })
const names: Record<string, string> = { 'youtube UCabc': 'Lo-fi Lab', 'twitch 42': 'Streamer' }
const nameOf = (key: string) => names[key]

// What the folders are once the rows are saved
const saved = (folders: VideoFolder[], rows: VideoFolder[]) => {
  const byId = new Map(folders.map((one) => [one.id, one]))
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

const before = [
  folder('mine'),
  folder('beats', { channel: 'youtube UCabc' }),
  folder('chill', { channel: 'youtube UCabc' }),
  folder('deep', { parentId: 'beats' }), // a sub-folder of a channel's folder
  folder('clips', { channel: 'twitch 42' }),
  folder('gone', { channel: 'twitch 99', deleted: true }),
]

describe('convertedChannelFolders', () => {
  test('one 📺 folder per channel, its folders inside, sub-folders kept, deleted ones left alone', () => {
    const after = saved(before, convertedChannelFolders(before, nameOf, 5))
    const parents = after.filter((one) => one.emoji === CHANNEL_EMOJI)
    expect(parents.map((one) => one.name).sort()).toEqual(['Lo-fi Lab', 'Streamer'])
    const lofi = parents.find((one) => one.name === 'Lo-fi Lab')!
    const byId = new Map(after.map((one) => [one.id, one]))
    expect(byId.get('beats')!.parentId).toBe(lofi.id)
    expect(byId.get('chill')!.parentId).toBe(lofi.id)
    expect(byId.get('deep')!.parentId).toBe('beats')
    expect(byId.get('mine')).toEqual(before[0])
    expect(byId.get('gone')).toEqual(before[5])
    // No live folder is a channel's any more; all of them still show
    expect(after.filter((one) => one.channel && !one.deleted)).toEqual([])
    expect(liveFolders(after).length).toBe(liveFolders(before).length + 2)
    // Changed rows sync (newer)
    expect(byId.get('beats')!.updatedAt).toBe(5)
    expect(lofi.id).toBe(lofi.id.toLowerCase()) // Dropbox lists file names in lower case
  })

  test('done once: nothing left to save the second time', () => {
    const after = saved(before, convertedChannelFolders(before, nameOf))
    expect(convertedChannelFolders(after, nameOf)).toEqual([])
  })

  test('two devices make the same 📺 folder', () => {
    const a = convertedChannelFolders(before, nameOf).filter((one) => one.emoji === CHANNEL_EMOJI).map((one) => one.id)
    const b = convertedChannelFolders([...before].reverse(), nameOf).filter((one) => one.emoji === CHANNEL_EMOJI).map((one) => one.id)
    expect(a.sort()).toEqual(b.sort())
  })

  test('nothing to do without channel folders', () => {
    expect(convertedChannelFolders([folder('mine'), folder('sub', { parentId: 'mine' })], nameOf)).toEqual([])
  })
})
