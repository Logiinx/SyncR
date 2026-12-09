import { expect, test, vi } from 'vitest'

// Add videos (videoPaste.ts linksIn): every link in a pasted text, however it's written

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => {} }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/db', () => ({ alertMarkId: (key: string) => key, changed: () => {}, db: {} }))
vi.mock('../src/queuedNote', () => ({ saveQueuedNote: () => {} }))
vi.mock('../src/video', () => ({ addOrFindVideo: async () => ({}), markOpened: async () => {}, setWatched: async () => {} }))
vi.mock('../src/videoPlaylists', () => ({ addPlaylist: async () => '' }))
vi.mock('../src/videoPlayer', () => ({ loadPlayerSettings: () => ({}), playVideo: () => {} }))
vi.mock('../src/videoPositions', () => ({ resumePosition: () => null, savePosition: () => {} }))
vi.mock('../src/videoQueue', () => ({ inQueue: () => false, queueFirst: () => {}, queueStarted: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => false }))

const { linksIn } = await import('../src/videoPaste')
const found = (text: string) => linksIn(text).map((url) => url.href)

test('one per line, with spaces, commas, words around them', () => {
  const a = 'https://www.youtube.com/watch?v=aaaaaaaaaaa'
  const b = 'https://youtu.be/bbbbbbbbbbb?t=90'
  const c = 'https://www.twitch.tv/videos/123456'
  expect(found(`${a}\n${b}\r\n\n${c}\n`)).toEqual([a, b, c])
  expect(found(`${a}, ${b}; ${c}`)).toEqual([a, b, c])
  expect(found(`Look at this: ${a}. And (${b}) or <${c}>!`)).toEqual([a, b, c])
})

test('bare YouTube and Twitch addresses count, other words with dots not', () => {
  expect(found('youtu.be/ccccccccccc and www.youtube.com/watch?v=ddddddddddd')).toEqual([
    'https://youtu.be/ccccccccccc',
    'https://www.youtube.com/watch?v=ddddddddddd',
  ])
  expect(found('see notes.txt or example.com, version 1.2')).toEqual([])
})

test('other sites with http count (skipped later, with why); the same link twice once', () => {
  expect(found('https://example.com/x https://youtu.be/eeeeeeeeeee https://youtu.be/eeeeeeeeeee')).toEqual([
    'https://example.com/x',
    'https://youtu.be/eeeeeeeeeee',
  ])
})

test('nothing in empty or plain text', () => {
  expect(found('')).toEqual([])
  expect(found('   \n  ')).toEqual([])
  expect(found('just some words')).toEqual([])
})
