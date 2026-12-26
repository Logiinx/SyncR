import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// The Worker (proxy/igdb-worker.js) when a site it asks is down or slow: it must say so, never
// "not found" or "not sold" (the app would keep that for days).

// @ts-expect-error plain JavaScript, as pasted into Cloudflare
const worker = (await import('../proxy/igdb-worker.js')).default
const env = { PROXY_PASSWORD: 'x', ITAD_KEY: 'k', GGDEALS_KEY: 'k', TWITCH_CLIENT_ID: 'a', TWITCH_CLIENT_SECRET: 'b' }
const ask = (path: string, body: object) =>
  worker.fetch(new Request(`https://w.test/${path}`, { method: 'POST', headers: { 'X-SyncR-Password': 'x' }, body: JSON.stringify(body) }), env) as Promise<Response>

let site: (url: string) => Response = () => Response.json({})
beforeEach(() => {
  vi.stubGlobal('fetch', async (url: string | URL) => (String(url).includes('id.twitch.tv') ? Response.json({ access_token: 't', expires_in: 9999 }) : site(String(url))))
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {} } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => void vi.unstubAllGlobals())

test('price history: IsThereAnyDeal busy at its first question is a failure, not "unknown game"', async () => {
  site = (url) => (url.includes('isthereanydeal') ? new Response('', { status: 429 }) : new Response('', { status: 500 }))
  expect(await (await ask('sales', { steamId: 10 })).json()).toEqual({ bigSales: [], history: null, historyFailed: true })
  site = (url) => (url.includes('isthereanydeal') ? Response.json({ found: false }) : new Response('', { status: 500 }))
  expect(await (await ask('sales', { steamId: 10 })).json()).toEqual({ bigSales: [], history: null })
})

test('prices: Steam down is an error, not "Not sold"', async () => {
  site = (url) => (url.includes('appdetails') ? new Response('', { status: 503 }) : Response.json({}))
  expect((await ask('prices', { steamIds: [10] })).status).toBe(502)
  site = (url) => (url.includes('appdetails') ? Response.json({ 10: { data: { price_overview: { final: 500, initial: 1000, discount_percent: 50 } } } }) : Response.json({}))
  expect((await (await ask('prices', { steamIds: [10] })).json())[10].steam).toEqual({ final: 500, initial: 1000, discount: 50 })
})

test('play times: IGDB refusing, or a page without its data, isn’t "not found"', async () => {
  site = () => Response.json([{ title: 'Too Many Requests' }], { status: 429 })
  expect((await ask('playtime', { igdbId: 1 })).status).toBe(502)
  site = () => new Response('<html>Back soon</html>')
  expect((await ask('playtime', { hltbId: 5 })).status).toBe(502)
  site = () => new Response('', { status: 404 })
  expect(await (await ask('playtime', { hltbId: 5 })).json()).toEqual({ id: null })
})

test('link cards: accents of pages in an older character set', async () => {
  const page = (head: string) => new Uint8Array(Buffer.from(`<html><head>${head}<title>Le caf\xe9 d'\xe9t\xe9</title></head>`, 'latin1'))
  site = () => new Response(page(''), { headers: { 'Content-Type': 'text/html; charset=ISO-8859-1' } })
  expect((await (await ask('preview', { url: 'https://old.test/' })).json()).title).toBe("Le café d'été")
  site = () => new Response(page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">'), { headers: { 'Content-Type': 'text/html' } })
  expect((await (await ask('preview', { url: 'https://old.test/' })).json()).title).toBe("Le café d'été")
  site = () => new Response('<html><head><title>Le café</title></head>', { headers: { 'Content-Type': 'text/html' } })
  expect((await (await ask('preview', { url: 'https://new.test/' })).json()).title).toBe('Le café')
})

test('link cards: Twitch videos and clips come from Twitch, not from their empty page', async () => {
  const asked: string[] = []
  const preview = async (url: string) => {
    const response = await ask('preview', { url })
    return { status: response.status, ...(await response.json()) }
  }
  const video = { title: 'Raid night !sub', user_name: 'Mira', published_at: '2026-12-01T20:00:00Z', view_count: 1200, thumbnail_url: 'https://t.test/a-%{width}x%{height}.jpg' }
  const clip = { title: 'The jump', broadcaster_name: 'Mira', created_at: '2026-12-02T20:00:00Z', view_count: 7, thumbnail_url: 'https://t.test/clip.jpg' }
  let twitch = () => Response.json({ data: [video] })
  site = (url) => {
    asked.push(url)
    return url.includes('api.twitch.tv') ? twitch() : new Response('<head><title>Twitch</title></head>', { headers: { 'Content-Type': 'text/html' } })
  }
  const isVideo = { status: 200, kind: 'video', site: 'Twitch', title: 'Raid night !sub', author: 'Mira', date: Date.parse(video.published_at), views: 1200, image: 'https://t.test/a-640x360.jpg' }
  for (const url of ['https://www.twitch.tv/videos/123?t=1h2m3s', 'https://m.twitch.tv/videos/123', 'https://twitch.tv/mira/v/123']) {
    expect(await preview(url)).toMatchObject({ ...isVideo, url })
    expect(asked.pop()).toMatch(/videos\?id=123$/)
  }
  // A stream still live: no picture yet
  for (const thumbnail_url of ['', 'https://vod-secure.twitch.tv/_404/404_processing_%{width}x%{height}.png']) {
    twitch = () => Response.json({ data: [{ ...video, thumbnail_url }] })
    expect((await preview('https://twitch.tv/videos/123')).image).toBe(null)
  }
  twitch = () => Response.json({ data: [clip] })
  for (const url of ['https://clips.twitch.tv/Some-Clip_1', 'https://www.twitch.tv/mira/clip/Some-Clip_1?x=1', 'https://clips.twitch.tv/embed?clip=Some-Clip_1&parent=a']) {
    expect(await preview(url)).toMatchObject({ kind: 'video', title: 'The jump', author: 'Mira', image: 'https://t.test/clip.jpg', views: 7 })
    expect(asked.pop()).toMatch(/clips\?id=Some-Clip_1$/)
  }
  // Deleted: no card. Twitch busy: asked again later, not "deleted".
  twitch = () => Response.json({ data: [] })
  expect(await preview('https://twitch.tv/videos/123')).toEqual({ status: 200, error: 'Video not found' })
  twitch = () => new Response('', { status: 503 })
  expect((await preview('https://twitch.tv/videos/123')).status).toBe(502)
  // Channels, a channel's list of videos or clips, and categories: their page says enough
  asked.length = 0
  for (const url of ['https://www.twitch.tv/mira', 'https://www.twitch.tv/mira/videos', 'https://www.twitch.tv/mira/clips', 'https://www.twitch.tv/directory']) expect((await preview(url)).kind).toBe('page')
  expect(asked.filter((url) => url.includes('api.twitch.tv'))).toEqual([])
})
