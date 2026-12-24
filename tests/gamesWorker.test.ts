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
