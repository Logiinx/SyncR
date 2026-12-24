// Game prices in euros: Steam's own price and the cheapest key (GG.deals), through our proxy's
// /prices route (proxy/igdb-worker.js). Looked up live, never saved or synced.
import { useEffect, useState } from 'react'
import { t } from './i18n'
import { clockTime, dayMonth, nearDay } from './dates'
import { db, isWatched, type Game } from './db'
import { findSteam, igdb, igdbProxyFetch, isComplete, loadConnection, steamFields, type IgdbExternal, type SteamRef } from './igdb'
import { loadSalesAhead } from './saleGuess'

export interface GamePrices {
  name?: string | null // the product the prices are for (GG.deals, else Steam's package name)
  steamUrl: string // the Steam store page (a game, or a package for some editions)
  from?: string // borrowed from this main game (no Steam page of its own, steamRefs)
  steam: { final: number; initial: number; discount: number } | null // cents; null = free or not sold
  deals: {
    url: string // the game's GG.deals page
    retail: string | null // cheapest official store, e.g. "17.99"
    keyshops: string | null // cheapest key or gift that works in France
    retailLow: string | null // all-time lows
    keyshopsLow: string | null
  } | null
  // Both missing from an older Worker's answer
  reviews?: { percent: number; count: number } | null // Steam's reviews: the positive ones, all of them
  saleEnd?: number | null // when Steam's discount ends
}

export type { SteamRef }

// Do the prices fit the game? Every word of the game's name must be in the product's name, so a
// DLC or an edition priced as another product (IGDB linked the wrong Steam page) is caught.
// No name (proxy before v0.23): no warning.
export const words = (name: string) =>
  name.toLowerCase().normalize('NFD').replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w && !['the', 'a', 'of', 'and'].includes(w))
export function pricesFit(gameName: string, prices: GamePrices) {
  return !prices.name || nameFits(gameName, prices.name)
}
export function nameFits(gameName: string, productName: string) {
  const product = new Set(words(productName))
  return words(gameName).every((w) => product.has(w))
}

type MainGame = Omit<IgdbExternal, 'id'> & { name?: string }
type IgdbWithMain = IgdbExternal & { game_type?: number; version_parent?: MainGame; parent_game?: MainGame }
const UPDATE = 14 // IGDB game type

// from: an edition or update without a Steam page of its own (IGDB often lists one Steam product
// several times, e.g. Sekiro's GOTY Edition) borrows its main game's, whose name this is
export async function steamRefs(igdbIds: number[]): Promise<Map<number, SteamRef & { from?: string }>> {
  const result = new Map<number, SteamRef & { from?: string }>()
  const main = (inside: string) => `${inside}name, ${steamFields(inside)}` // i18n-ok
  for (let i = 0; i < igdbIds.length; i += 500) {
    const ids = igdbIds.slice(i, i + 500)
    const games = await igdb<IgdbWithMain>(
      'games',
      `fields ${steamFields()}, game_type, ${main('version_parent.')}, ${main('parent_game.')}; where id = (${ids.join(',')}); limit 500;`, // i18n-ok
    )
    for (const game of games) {
      const steam = findSteam(game)
      if (steam) {
        result.set(game.id, steam)
        continue
      }
      // Not DLCs: they're sold apart, their main game's prices would be wrong
      const parent = game.version_parent ?? (game.game_type === UPDATE ? game.parent_game : undefined)
      const borrowed = parent && findSteam({ id: 0, ...parent })
      if (borrowed) result.set(game.id, { ...borrowed, from: parent.name })
    }
  }
  return result
}

// Kept a few minutes, so opening a game right after the start lookup doesn't ask again
const CACHE_MS = 10 * 60_000
const cache = new Map<number, { prices: GamePrices | null; time: number }>()

// Per request: GG.deals allows 100 lookups a minute (games, packages and bundles together) and
// 1000 an hour; the worker asks Steam one package at a time (Workers: 50 own requests)
const MAX_LOOKUPS = 100
const MAX_SUBS = 20

// GG.deals' minute counter, from the last answer (the worker passes it as _rate; GG.deals reports
// only the minute, not the hour): a request that wouldn't fit waits for the reset instead of
// failing (over the limit = no data at all)
let minute: { remaining: number; reset: number } | null = null
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Background lookups (price checks, the start lookup of editions) give way to what's on screen:
// at most 50 at a time, and only while 50 more stay free this minute; else they wait for the next
const BACKGROUND_SHARE = 50
export interface LookupOptions {
  background?: boolean
}

// How many lookups this device has asked GG.deals for (priceWatch.ts paces its checks with it)
let asked = 0
export const lookupsAsked = () => asked

// Prices by IGDB id; null = not on Steam
export async function gamePrices(igdbIds: number[], options: LookupOptions = {}): Promise<Map<number, GamePrices | null>> {
  const result = new Map<number, GamePrices | null>()
  const missing = igdbIds.filter((id) => {
    const cached = cache.get(id)
    if (cached && Date.now() - cached.time < CACHE_MS) result.set(id, cached.prices)
    return !result.has(id)
  })
  if (missing.length === 0) return result
  const steam = await steamRefs(missing)
  const found = await steamPrices([...steam.values()], options)
  for (const id of missing) {
    const ref = steam.get(id)
    const prices = ref ? found.get(refKey(ref)) ?? null : null
    result.set(id, prices && ref?.from ? { ...prices, from: ref.from } : prices)
    cache.set(id, { prices: result.get(id)!, time: Date.now() })
  }
  listeners.forEach((listener) => listener())
  return result
}

export const refKey = (ref: SteamRef) => `${ref.kind}${ref.id}`

// GG.deals' limit counters as the worker passes them (strings; reset in seconds since 1970)
interface Rate {
  limit: string | null
  remaining: string | null
  reset: string | null
  limited: boolean
}

// Prices of Steam pages (games, packages, bundles), by refKey; null = not known. No cache.
export async function steamPrices(refs: SteamRef[], { background }: LookupOptions = {}): Promise<Map<string, GamePrices | null>> {
  const maxBatch = background ? BACKGROUND_SHARE : MAX_LOOKUPS
  const keepFree = background ? BACKGROUND_SHARE : 0
  const result = new Map<string, GamePrices | null>()
  let batch: SteamRef[] = []
  const ask = async () => {
    const body = {
      steamIds: batch.filter((r) => r.kind === 'app').map((r) => r.id),
      subIds: batch.filter((r) => r.kind === 'sub').map((r) => r.id),
      bundleIds: batch.filter((r) => r.kind === 'bundle').map((r) => r.id),
    }
    // (a minute at most, even when this device's clock is wrong)
    if (minute && minute.remaining < batch.length + keepFree && Date.now() < minute.reset) await sleep(Math.min(minute.reset - Date.now(), 60_000) + 1000)
    if (minute) minute.remaining -= batch.length // another lookup starting meanwhile counts it; the answer has the real number
    asked += batch.length
    const response = await igdbProxyFetch('prices', JSON.stringify(body), 20_000)
    if (!response.ok) throw new Error(t('Price lookup failed ({status})', { status: response.status }))
    const { _rate: rate, ...answer }: Record<string, Omit<GamePrices, 'steamUrl'>> & { _rate?: Rate } = await response.json()
    if (rate?.remaining != null && rate.reset != null) minute = { remaining: Number(rate.remaining), reset: Number(rate.reset) * 1000 }
    // Over GG.deals' limit: no key prices came. Fail, rather than show (and keep) prices without them.
    if (rate?.limited) throw new Error(t('GG.deals limit reached, try again later'))
    for (const ref of batch) {
      const found = answer[ref.kind === 'app' ? ref.id : `${ref.kind}${ref.id}`]
      result.set(refKey(ref), found ? { steamUrl: `https://store.steampowered.com/${ref.kind}/${ref.id}/`, ...found } : null)
    }
    batch = []
  }
  for (const ref of refs) {
    if (result.has(refKey(ref)) || batch.some((b) => refKey(b) === refKey(ref))) continue // asked already
    batch.push(ref)
    if (batch.length === maxBatch || batch.filter((b) => b.kind === 'sub').length === MAX_SUBS) await ask()
  }
  if (batch.length > 0) await ask()
  return result
}

// The lists show only what's already known (no lookup of their own); they update when new prices arrive
const listeners = new Set<() => void>()

// Re-renders when new prices arrive (also the To buy order, GamesView.tsx)
export function usePricesVersion() {
  const [version, setVersion] = useState(0)
  useEffect(() => {
    const listener = () => setVersion((v) => v + 1)
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, [])
  return version
}

export function useKnownPrice(igdbId: number): GamePrices | null | undefined {
  usePricesVersion()
  return cache.get(igdbId)?.prices
}

// A game's Steam discount right now (%), 0 when not on sale or not known yet: To buy's order
export const knownDiscount = (igdbId: number) => cache.get(igdbId)?.prices?.steam?.discount ?? 0

// The games that show prices in the lists: To buy, and watched Upcoming games (pre-orders)
export const hasPriceLine = (game: Game) => game.status === 'tobuy' || (game.status === 'waiting' && isWatched(game))

// Prices loaded ahead, so their game windows open with them (user, 2026-12-16): the lines above,
// plus every Upcoming game (pre-ordered or not, watched or not)
const pricesAhead = (game: Game) => hasPriceLine(game) || game.status === 'waiting'

// Prices of all those games at once: at start (games.ts) and when the To buy or Upcoming list
// opens. Only those older than CACHE_MS are asked again. Quietly does nothing when it can't.
// While it runs, a price line not known yet shows a placeholder (listPricesLoading).
// Called while it runs (SyncR starting on the Games tab): the same one, not a second lookup.
let listLoads = 0
export const listPricesLoading = () => listLoads > 0
const loadsChanged = (change: number) => {
  listLoads += change
  listeners.forEach((listener) => listener())
}
let listRun: Promise<void> | null = null
export const loadListPrices = () => (listRun ??= askListPrices().then(() => {}).finally(() => (listRun = null)))

// Only the games never asked yet: one just added (games.ts addGame), or come with a sync. After a
// failure not again for 10 min: syncs can follow each other closely, and GG.deals counts each ask.
let newPricesFrom = 0
export async function loadNewPrices() {
  await listRun
  if (Date.now() < newPricesFrom || !isComplete(await loadConnection())) return
  const isNew = (game: Game) => !cache.has(game.igdbId)
  if ((await db.games.filter((g) => pricesAhead(g) && !g.deleted && isNew(g)).count()) === 0) return
  if (!(await askListPrices(isNew))) newPricesFrom = Date.now() + CACHE_MS
}

// false: it failed
async function askListPrices(which: (game: Game) => boolean = () => true): Promise<boolean> {
  loadsChanged(1)
  try {
    if (!isComplete(await loadConnection())) return true
    const games = await db.games.filter((g) => pricesAhead(g) && !g.deleted && which(g)).toArray()
    if (games.length > 0) {
      const found = await gamePrices(games.map((g) => g.igdbId))
      // Then their price charts and sale lines, in the background (saleGuess.ts)
      void loadSalesAhead([...found.values()].filter((prices) => prices !== null))
    }
    return true
  } catch (e) {
    console.warn('Price lookup failed', e)
    return false
  } finally {
    loadsChanged(-1)
  }
}

// "17,99 €" from cents or from GG.deals' "17.99"
export function formatEuros(value: number | string): string {
  const euros = typeof value === 'number' ? value / 100 : Number(value)
  return euros.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' })
}

// Good, mixed or bad: Steam's own limits
export const reviewsVerdict = (percent: number) => (percent >= 70 ? 'good' : percent >= 40 ? 'mixed' : 'bad')

// When Steam's discount ends: "until 4 Jan", "until tomorrow", then on the last day "until 19:00
// today" (lastDay: orange). Null when unknown, or over since the prices were asked.
export function saleEndText({ steam, saleEnd }: GamePrices): { text: string; lastDay: boolean } | null {
  if (!steam?.discount || !saleEnd || saleEnd <= Date.now()) return null
  const near = nearDay(saleEnd)
  if (near === t('Today')) return { text: t('until {time} today', { time: clockTime(saleEnd) }), lastDay: true }
  return { text: near ? t('until tomorrow') : t('until {day}', { day: dayMonth(saleEnd) }), lastDay: false }
}

// Prices still fresh in the cache: a game window shows them from its first frame, with no
// loading moment (a window drawn short, then growing at once, jumped)
// One game's prices for the game windows: undefined while loading, null when there's nothing
// to show (not on Steam, game search not set up, offline). A price older than CACHE_MS shows at
// once and is asked again quietly (user, 2026-12-16: no gray lines for a game already seen); a
// failed refresh keeps it.
export function useGamePrices(igdbId: number): GamePrices | null | undefined {
  const [prices, setPrices] = useState<GamePrices | null | undefined>(() => cache.get(igdbId)?.prices)
  useEffect(() => {
    let current = true
    const cached = cache.get(igdbId)
    setPrices(cached?.prices)
    if (cached && Date.now() - cached.time < CACHE_MS) return
    loadConnection()
      .then((connection) => (isComplete(connection) ? gamePrices([igdbId]) : null))
      .then((result) => current && setPrices(result?.get(igdbId) ?? cached?.prices ?? null))
      .catch(() => current && setPrices(cached?.prices ?? null))
    return () => {
      current = false
    }
  }, [igdbId])
  return prices
}
