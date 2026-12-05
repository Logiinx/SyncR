import { expect, test, vi } from 'vitest'

// Another streamer's POV (videoPov.ts): their past stream running at the same moment, and how far in.

vi.mock('../src/db', () => ({ alertMarkId: (id: string) => id, db: {} }))
vi.mock('../src/igdb', () => ({ igdbProxyFetch: async () => new Response('{}') }))

const videoPov = await import('../src/videoPov')
const { pickPov, twitchLogin } = videoPov

const HOUR = 3_600_000
const start = Date.parse('2026-11-01T12:00:00Z')
const video = (id: string, hoursIn: number, hours: number, kind = 'archive') => ({ id, kind, published: start + hoursIn * HOUR, duration: hours * 3600 })

test('the stream running then, and the same moment in it', () => {
  const found = pickPov([video('a', -2, 1), video('b', 0, 5), video('c', 6, 3)], start + 1.5 * HOUR)
  expect(found?.video.id).toBe('b')
  expect(found?.at).toBe(1.5 * 3600)
})

test('nothing when they were not live then', () => {
  expect(pickPov([video('a', 0, 1), video('b', 3, 1)], start + 2 * HOUR)).toBeNull()
  expect(pickPov([], start)).toBeNull()
})

test('its first and last second count', () => {
  expect(pickPov([video('a', 0, 1)], start)?.at).toBe(0)
  expect(pickPov([video('a', 0, 1)], start + HOUR)?.at).toBe(3600)
})

test('highlights and uploads are not a POV', () => {
  expect(pickPov([video('h', 0, 2, 'highlight'), video('u', 0, 2, 'upload')], start + HOUR)).toBeNull()
})

test('a restart: the part that started last before the moment', () => {
  expect(pickPov([video('1', 0, 48), video('2', 47.5, 10)], start + 47.8 * HOUR)?.video.id).toBe('2')
})

test('a Twitch name as typed or pasted', () => {
  expect(twitchLogin('  Some_Streamer ')).toBe('some_streamer')
  expect(twitchLogin('@name')).toBe('name')
  expect(twitchLogin('https://www.twitch.tv/name/')).toBe('name')
  expect(twitchLogin('twitch.tv/name')).toBe('name')
  expect(twitchLogin('two words')).toBeNull()
  expect(twitchLogin('youtube.com/@name')).toBeNull()
  expect(twitchLogin('')).toBeNull()
})

test('back to the same moment in the first video', () => {
  const { sameMoment } = videoPov
  // 10 min into a POV that started 1 h after the first video: 1 h 10 in the first one
  expect(sameMoment(start + HOUR, 600, start)).toBe(4200)
  // Before its start, or past its end: kept inside it
  expect(sameMoment(start, 0, start + HOUR)).toBe(0)
  expect(sameMoment(start + 5 * HOUR, 0, start, 3600)).toBe(3600)
  expect(sameMoment(start + 5 * HOUR, 0, start)).toBe(5 * 3600)
})
