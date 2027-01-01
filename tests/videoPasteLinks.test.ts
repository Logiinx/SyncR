import { expect, test, vi } from 'vitest'

// Add videos (videoPaste.ts linksIn): every link in a pasted text, however it's written

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => {} }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../src/i18n', () => ({ t: (text: string) => text }))
vi.mock('../src/db', () => ({ alertMarkId: (key: string) => key, changed: () => {}, db: {} }))
vi.mock('../src/queuedNote', () => ({ saveQueuedNote: () => {} }))
let answer: { video: { id: string; watched: boolean; duration: number }; already: string | null; playlistId?: string }
const unwatched: string[] = []
vi.mock('../src/video', () => ({ addOrFindVideo: async () => answer, markOpened: async () => {}, setWatched: async (id: string) => void unwatched.push(id) }))
vi.mock('../src/videoPlaylists', () => ({ addPlaylist: async () => '' }))
vi.mock('../src/videoPlayer', () => ({ loadPlayerSettings: () => ({}), playVideo: () => {} }))
vi.mock('../src/videoPositions', () => ({ resumePosition: () => null, savePosition: () => {} }))
vi.mock('../src/videoQueue', () => ({ backInQueue: () => {}, inQueue: () => true, leaveQueue: () => {}, queueFirst: () => {}, queueNow: () => [], queueStarted: () => {} }))
vi.mock('../src/platform', () => ({ isPcApp: () => false }))

const { linksIn, openPastedLink } = await import('../src/videoPaste')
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

test('a watched playlist video copied again: not watched any more, or the Queue wouldn’t show it', async () => {
  answer = { video: { id: 'youtube-a', watched: true, duration: 60 }, already: 'playlist', playlistId: 'p' }
  const result = await openPastedLink(new URL('https://youtu.be/aaaaaaaaaaa'))
  expect(unwatched).toEqual(['youtube-a'])
  expect(result).toMatchObject({ kind: 'queued', already: false }) // it wasn't showing there
})

test('“Already in the Queue” only for one that showed there', async () => {
  answer = { video: { id: 'youtube-a', watched: false, duration: 60 }, already: null } // played from a note's link before
  expect(await openPastedLink(new URL('https://youtu.be/aaaaaaaaaaa'))).toMatchObject({ already: false })
  answer = { ...answer, already: 'towatch' }
  expect(await openPastedLink(new URL('https://youtu.be/aaaaaaaaaaa'))).toMatchObject({ already: true })
})
