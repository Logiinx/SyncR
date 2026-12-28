import { useLiveQuery } from 'dexie-react-hooks'
import { t } from './i18n'
import { changed, db } from './db'
import { read } from './localState'
import { steamLink } from './steamLink'

// Game data from IGDB, through SyncR's own proxy (proxy/igdb-worker.js, a Cloudflare Worker):
// IGDB can't be called from a web page directly and needs a secret that can't be in the app.
// The proxy's address and password are set in Settings and synced to all devices (a synced
// setting, encrypted like everything else in Dropbox).

export interface IgdbConnection {
  url: string // e.g. https://syncr-igdb.<name>.workers.dev
  password: string
}

const SETTING = 'igdb-proxy' // lower case: Dropbox lists file names in lower case
const EMPTY: IgdbConnection = { url: '', password: '' }

export async function loadConnection(): Promise<IgdbConnection> {
  const row = await db.settings.get(SETTING)
  return (row?.value as IgdbConnection | undefined) ?? EMPTY
}

// Keeps what sync knows about the last synced version (syncedRev, …)
export async function saveConnection(connection: IgdbConnection) {
  const change = { value: connection, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  changed()
}

// Up to v0.11.0 the connection was kept per device (localStorage "igdb"). Moves it into the
// synced setting once, if there's none yet. Called at start (App, via startGameChecks).
export async function moveOldConnection() {
  const old = read<IgdbConnection>('igdb', EMPTY)
  if (old.url && !(await db.settings.get(SETTING))) await saveConnection(old)
  localStorage.removeItem('igdb')
}

export const isComplete = (connection?: IgdbConnection) => !!connection?.url && !!connection.password

// For the UI: the connection, updated when it changes (also from sync). undefined while loading.
export function useConnection() {
  return useLiveQuery(loadConnection, [])
}

// The address as typed, made absolute: without "https://" the browser would treat it as a
// path inside SyncR's own site (and get SyncR's page back instead of game data)
function proxyUrl(typed: string) {
  const url = typed.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(url) ? url : `https://${url}`
}

// Another request to the same proxy, e.g. Google Calendar's sign-in (google.ts)
export async function igdbProxyFetch(path: string, body: string, timeoutMs: number) {
  const connection = await loadConnection()
  if (!isComplete(connection)) throw new Error(t('Set up the proxy first (Settings → Accounts)'))
  try {
    return await fetch(`${proxyUrl(connection.url)}/${path}`, {
      method: 'POST',
      headers: { 'X-SyncR-Password': connection.password },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (cause) {
    throw Object.assign(new Error(t('Couldn’t reach SyncR’s proxy (offline, or wrong address?)'), { cause }), { offline: true })
  }
}

// One IGDB query, e.g. igdb('games', 'search "Guild Wars"; fields name; limit 5;')
// connection: to check one that isn't saved yet (Settings); otherwise the saved one.
export async function igdb<T>(endpoint: string, query: string, connection?: IgdbConnection): Promise<T[]> {
  connection ??= await loadConnection()
  if (!isComplete(connection)) throw new Error(t('Set up the proxy first (Settings → Accounts)'))
  let response: Response
  try {
    response = await fetch(`${proxyUrl(connection.url)}/${endpoint}`, {
      method: 'POST',
      headers: { 'X-SyncR-Password': connection.password },
      body: query,
      // A request that hangs (e.g. after the PC slept) would block the checks waiting on it
      signal: AbortSignal.timeout(30_000),
    })
  } catch (cause) {
    throw new Error(t('Couldn’t reach SyncR’s proxy (offline, or wrong address?)'), { cause })
  }
  if (response.status === 401) throw new Error(t('Wrong proxy password'))
  if (!response.ok) throw new Error(t('Game search failed ({status}): {details}', { status: response.status, details: await response.text() }))
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error(t('The proxy address is wrong (it answered with a web page)'))
  }
  // Cut halfway: said like offline, not in the browser's own words
  return response.json().catch((cause) => {
    throw new Error(t('Couldn’t reach SyncR’s proxy (offline, or wrong address?)'), { cause })
  })
}

// ---------- Games and their release dates ----------

// A game as found in IGDB, before it's in the list
export interface FoundGame {
  igdbId: number
  name: string
  coverId?: string
  releaseDate?: number // ms, exact day only (see trackedRelease)
  releaseLabel?: string // a vague date instead, e.g. "Q1 2027"; neither = not announced (TBA)
  platforms: string[]
}

interface IgdbReleaseDate {
  date?: number // seconds
  date_format?: number // 0 = exact day, 1 = month, 2 = year, 3–6 = quarter, 7 = TBD
  platform?: number
  human?: string
  status?: { name?: string }
}

interface IgdbGame {
  id: number
  name: string
  first_release_date?: number // seconds
  cover?: { image_id: string }
  platforms?: { name: string; abbreviation?: string }[]
  release_dates?: IgdbReleaseDate[]
}

const STEAM = 1 // IGDB external game source

// A game's store links: its Steam page (findSteam)
const STEAM_FIELDS = 'external_games.uid, external_games.external_game_source, external_games.category, websites.url' // i18n-ok
// The same, inside another field ("version_parent.")
export const steamFields = (inside = '') => STEAM_FIELDS.split(', ').map((field) => inside + field).join(', ')
export interface IgdbExternal {
  id: number
  external_games?: { uid?: string; external_game_source?: number; category?: number }[]
  websites?: { url?: string }[]
}

// Where a game is sold on Steam: a game page ("app"), or a package ("sub") for editions sold as
// a bundle of the game and its add-ons (e.g. Fallout: New Vegas Ultimate Edition)
export interface SteamRef {
  kind: 'app' | 'sub' | 'bundle' // bundle: only editions (editions.ts), GG.deals' prices only
  id: number
}

// The Steam store page among the game's web links first (the current one: IGDB's other Steam
// links can be old pages, e.g. Fallout: New Vegas also lists a removed one), else IGDB's Steam
// link, else a package page (editions often have only that). Games not on Steam are left out.
export function findSteam(game: IgdbExternal): SteamRef | undefined {
  const page = (kind: SteamRef['kind']) => {
    for (const site of game.websites ?? []) {
      const match = site.url?.match(new RegExp(`store\\.steampowered\\.com/${kind}/(\\d+)`))
      if (match) return { kind, id: Number(match[1]) }
    }
  }
  const linked = game.external_games?.find((e) => (e.external_game_source ?? e.category) === STEAM && Number(e.uid) > 0)
  return page('app') ?? (linked && { kind: 'app', id: Number(linked.uid) }) ?? page('sub')
}

// Everything SyncR reads about a game, in one request
const GAME_FIELDS =
  'name, first_release_date, cover.image_id, platforms.name, platforms.abbreviation, release_dates.date, release_dates.date_format, release_dates.platform, release_dates.human, release_dates.status.name' // i18n-ok

// IGDB game types: main game 0, standalone expansion 4, remake 8, remaster 9,
// expanded game 10, port 11. Left out unless asked: DLC 1, expansion 2, bundle 3, mod 5,
// episode 6, season 7, fork 12, pack 13, update 14. Editions ("Gold Edition") have a version_parent.
const MAIN_GAME_TYPES = '(0,4,8,9,10,11)'

const PC = 6 // IGDB platform ids
const ANDROID = 34
const PAGE = 500 // IGDB's maximum per request

// IGDB also lists Alpha, Beta, Early Access, Advanced Access (early play for pre-orders),
// Offline and Cancelled dates. Only the real release counts (most entries have no status).
function isFullRelease(release: IgdbReleaseDate) {
  return !release.status || release.status.name === 'Full Release'
}

// The release date SyncR follows: the PC release if the game comes to PC, else Android, else
// the first release on any other platform (consoles). Full releases only. An exact day gives
// releaseDate; a vague one ("Q1 2027") only a label, so it never counts as "out".
function trackedRelease(game: IgdbGame): Pick<FoundGame, 'releaseDate' | 'releaseLabel'> {
  const full = (game.release_dates ?? []).filter((r) => isFullRelease(r) && (r.date || r.human))
  if (full.length === 0) {
    return game.first_release_date ? { releaseDate: game.first_release_date * 1000 } : {}
  }
  const onPlatform = [PC, ANDROID].map((p) => full.filter((r) => r.platform === p)).find((list) => list.length > 0)
  // Earliest first; entries without a date (TBD) last
  const first = [...(onPlatform ?? full)].sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity))[0]
  if (first.date && !first.date_format) return { releaseDate: first.date * 1000 }
  return first.human && first.human !== 'TBD' ? { releaseLabel: first.human } : {}
}

const SEARCH_LIMIT = 50 // matches fetched per query, to have popular ones to sort
const SEARCH_SHOWN = 20
const WANT_TO_PLAY = 2 // IGDB popularity types
const VISITS = 1

// "Cronos: The New Dawn" → ['cronos', 'the', 'new', 'dawn'] (punctuation ignored)
const nameWords = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

// Two queries, because IGDB's own search only matches whole words ("Cronos the new d" finds
// nothing): its search, plus names containing every typed word, each as the start of a word
// in the name (so a word still being typed counts). Exact names first, then most popular.
// A search result that is another result again on Steam (only with DLCs and editions included,
// as IGDB often lists one Steam product several times): the name of the one to pick. 'steam':
// the same Steam page; 'edition': an edition or update without a Steam page of its own.
export interface SameAs {
  name: string
  kind: 'steam' | 'edition'
}

type IgdbSearchGame = IgdbGame & IgdbExternal & { version_parent?: number; parent_game?: number; game_type?: number }

const MAIN_TYPES = [0, 4, 8, 9, 10, 11] // as MAIN_GAME_TYPES
const DLC_TYPES = [1, 2]
const UPDATE = 14

function findSameAs(shown: IgdbSearchGame[]) {
  const result = new Map<number, SameAs>()
  const isMain = (game: IgdbSearchGame) => !game.version_parent && MAIN_TYPES.includes(game.game_type ?? 0)
  const steamKey = (game: IgdbSearchGame) => {
    const ref = findSteam(game)
    return ref && `${ref.kind}-${ref.id}`
  }
  // One per Steam page: a main game, else the first shown
  const kept = new Map<string, IgdbSearchGame>()
  for (const game of shown) {
    const key = steamKey(game)
    const before = key && kept.get(key)
    if (key && (!before || (isMain(game) && !isMain(before)))) kept.set(key, game)
  }
  const byId = new Map(shown.map((game) => [game.id, game]))
  for (const game of shown) {
    const key = steamKey(game)
    if (key) {
      const main = kept.get(key)!
      if (main !== game) result.set(game.id, { name: main.name, kind: 'steam' })
      continue
    }
    // Not DLCs: they're their own products, sold apart
    const parent = byId.get(game.version_parent ?? (game.game_type === UPDATE ? game.parent_game ?? 0 : 0))
    if (parent) result.set(game.id, { name: parent.name, kind: 'edition' })
  }
  return result
}

// The game sold on a Steam page (a pasted link), DLC or not. IGDB can link several to one page:
// the game or DLC itself wins over its editions, bundles and updates. By its Steam id first
// (fast); a few games only have the page among their web links (slower, so only when needed).
async function gameOnSteam(app: number): Promise<IgdbSearchGame | undefined> {
  const ask = (where: string) =>
    igdb<IgdbSearchGame>('games', `fields ${GAME_FIELDS}, version_parent, game_type, ${STEAM_FIELDS}; where ${where}; limit ${PAGE};`)
  const isPage = (game: IgdbSearchGame) => {
    const ref = findSteam(game)
    return ref?.kind === 'app' && ref.id === app
  }
  const isItself = (game: IgdbSearchGame) => !game.version_parent && [...MAIN_TYPES, ...DLC_TYPES].includes(game.game_type ?? 0)
  const rank = (game: IgdbSearchGame) => (isPage(game) ? 0 : 2) + (isItself(game) ? 0 : 1)
  const best = (games: IgdbSearchGame[]) => [...games].sort((a, b) => rank(a) - rank(b))[0] as IgdbSearchGame | undefined

  const linked = (await ask(`external_games.uid = "${app}"`)).filter((game) =>
    game.external_games?.some((e) => (e.external_game_source ?? e.category) === STEAM && Number(e.uid) === app),
  )
  const found = best(linked)
  if (found && isItself(found)) return found
  const page = `store.steampowered.com/app/${app}` // i18n-ok
  const byPage = await ask(`websites.url ~ *"${page}" | websites.url ~ *"${page}/"*`) // i18n-ok
  return best([...linked, ...byPage.filter(isPage)])
}

// link: why a pasted Steam link gives no game: IGDB doesn't know its page, or it's not a game's page
export interface SearchResult {
  games: FoundGame[]
  sameAs: Map<number, SameAs>
  link?: 'unknown' | 'other'
}

export async function searchGames(text: string, includeDlc: boolean): Promise<SearchResult> {
  const pasted = steamLink(text)
  if (pasted) {
    const game = pasted === 'other' ? undefined : await gameOnSteam(pasted.app)
    if (game) return { games: [toFoundGame(game)], sameAs: new Map() }
    return { games: [], sameAs: new Map(), link: pasted === 'other' ? 'other' : 'unknown' }
  }
  const typed = nameWords(text)
  if (typed.length === 0) return { games: [], sameAs: new Map() }
  const filter = includeDlc ? [] : [`game_type = ${MAIN_GAME_TYPES}`, 'version_parent = null']
  const searchWhere = filter.length ? ` where ${filter.join(' & ')};` : ''
  const nameWhere = [...typed.map((word) => `name ~ *"${word}"*`), ...filter].join(' & ') // i18n-ok
  const fields = includeDlc ? `${GAME_FIELDS}, version_parent, parent_game, game_type, ${STEAM_FIELDS}` : GAME_FIELDS
  const [bySearch, byName] = await Promise.all([
    igdb<IgdbSearchGame>('games', `search "${typed.join(' ')}"; fields ${fields};${searchWhere} limit ${SEARCH_LIMIT};`),
    igdb<IgdbSearchGame>('games', `fields ${fields}; where ${nameWhere}; sort hypes desc; limit ${SEARCH_LIMIT};`),
  ])
  const startsWords = (game: IgdbGame) => {
    const words = nameWords(game.name)
    return typed.every((t) => words.some((w) => w.startsWith(t)))
  }
  const games = new Map<number, IgdbSearchGame>()
  for (const game of [...bySearch, ...byName.filter(startsWords)]) games.set(game.id, game)

  const score = await popularity([...games.keys()])
  const exact = (game: IgdbGame) => (nameWords(game.name).join(' ') === typed.join(' ') ? 1 : 0)
  const rank = (game: IgdbGame) => [exact(game), score.get(game.id)?.wantToPlay ?? 0, score.get(game.id)?.visits ?? 0]
  const shown = [...games.values()]
    .sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)]
      return rb[0] - ra[0] || rb[1] - ra[1] || rb[2] - ra[2]
    })
    .slice(0, SEARCH_SHOWN)
  return { games: shown.map(toFoundGame), sameAs: includeDlc ? findSameAs(shown) : new Map() }
}

// IGDB's popularity scores: "Want to Play" ranks best (also covers upcoming games),
// visits break ties. Without them (request failed) the results keep IGDB's order.
async function popularity(ids: number[]) {
  const score = new Map<number, { wantToPlay?: number; visits?: number }>()
  if (ids.length === 0) return score
  try {
    const rows = await igdb<{ game_id: number; popularity_type: number; value: number }>(
      'popularity_primitives',
      `fields game_id, popularity_type, value; where game_id = (${ids.join(',')}) & popularity_type = (${WANT_TO_PLAY},${VISITS}); limit ${PAGE};`,
    )
    for (const row of rows) {
      const entry = score.get(row.game_id) ?? {}
      if (row.popularity_type === WANT_TO_PLAY) entry.wantToPlay = row.value
      else entry.visits = row.value
      score.set(row.game_id, entry)
    }
  } catch (e) {
    console.warn('Game popularity not read', e) // the order stays without it
  }
  return score
}

// Fresh data for games already in the list (the daily refresh, games.ts)
export async function fetchGames(igdbIds: number[]): Promise<FoundGame[]> {
  const found: FoundGame[] = []
  for (let offset = 0; offset < igdbIds.length; offset += PAGE) {
    const ids = igdbIds.slice(offset, offset + PAGE)
    const games = await igdb<IgdbGame>('games', `fields ${GAME_FIELDS}; where id = (${ids.join(',')}); limit ${PAGE};`)
    found.push(...games.map(toFoundGame))
  }
  return found
}

function toFoundGame(game: IgdbGame): FoundGame {
  return {
    igdbId: game.id,
    name: game.name,
    coverId: game.cover?.image_id,
    ...trackedRelease(game),
    platforms: (game.platforms ?? []).map((p) => p.abbreviation || p.name),
  }
}

// ---------- Steam import (SteamImport.tsx) ----------

const STEAM_SOURCE = 1 // IGDB external game source "Steam"
// Steam ids per request: an id can match several IGDB games (editions, other stores using the
// same number), so 100 ids leave room under the 500 answers per request
const STEAM_PAGE = 100

interface IgdbSteamGame extends IgdbGame {
  version_parent?: number
  external_games?: { uid?: string; external_game_source?: number; category?: number }[]
}

// IGDB's game for each of these Steam app ids. Ids IGDB doesn't know are left out; when several
// IGDB games list the same id (editions), the main game wins.
export async function gamesBySteamIds(appIds: number[]): Promise<Map<number, FoundGame>> {
  const result = new Map<number, { game: FoundGame; main: boolean }>()
  for (let offset = 0; offset < appIds.length; offset += STEAM_PAGE) {
    const ids = appIds.slice(offset, offset + STEAM_PAGE)
    const games = await igdb<IgdbSteamGame>(
      'games',
      `fields ${GAME_FIELDS}, version_parent, external_games.uid, external_games.external_game_source, external_games.category; where external_games.uid = (${ids.map((id) => `"${id}"`).join(',')}); limit ${PAGE};`,
    )
    for (const game of games) {
      const main = !game.version_parent
      for (const link of game.external_games ?? []) {
        const appId = Number(link.uid)
        if ((link.external_game_source ?? link.category) !== STEAM_SOURCE || !ids.includes(appId)) continue
        const before = result.get(appId)
        if (!before || (main && !before.main)) result.set(appId, { game: toFoundGame(game), main })
      }
    }
  }
  return new Map([...result].map(([appId, { game }]) => [appId, game]))
}

// ---------- Calendar: upcoming PC games ----------

// A game in the calendar: its first PC release inside the calendar's range
export interface UpcomingGame extends FoundGame {
  pcDate: number // ms
  exact: boolean // false: only a month, quarter or year is known ("Q1 2027")
  monthOnly: boolean // only the month is known ("Nov 2026")
  vagueLabel: string // IGDB's text for a vague date, e.g. "Nov 2026", "Q1 2027", "2026"
  rank: number // place in Steam's most wishlisted upcoming games (1 = most wishlisted), or for an early access game, in its most played
  earlyAccess: boolean // already playable in early access: this is its full release
}

const MOST_WISHLISTED = 10 // IGDB popularity types: Steam's "Most Wishlisted Upcoming"
const MOST_PLAYED = 5 // Steam's "24hr Peak Players"
const EARLY_ACCESS = 3 // IGDB release statuses
const FULL_RELEASE = 6
export const POPULAR_MAX = 1000 // the calendar can show up to Steam's top 1000 wishlisted
export const CALENDAR_MONTHS = 6

// The calendar's range: from today (midnight) to 6 months later, in ms
export function calendarRange() {
  const start = new Date().setHours(0, 0, 0, 0)
  const end = new Date(start).setMonth(new Date(start).getMonth() + CALENDAR_MONTHS)
  return { start, end }
}

function toUpcoming(game: IgdbGame, pc: IgdbReleaseDate, rank: number, earlyAccess: boolean): UpcomingGame {
  return {
    ...toFoundGame(game),
    pcDate: pc.date! * 1000,
    exact: !pc.date_format, // 0 = exact day
    monthOnly: pc.date_format === 1,
    vagueLabel: pc.human ?? '',
    rank,
    earlyAccess,
  }
}

const byDate = (a: UpcomingGame, b: UpcomingGame) => a.pcDate - b.pcDate || a.name.localeCompare(b.name)

// Popular upcoming PC games: Steam's top 1000 most wishlisted, keeping those with a PC release
// between today and 6 months from now. Each game keeps its rank, so the calendar can show the
// top 100 / 300 / 500 / 1000 without asking again. Requests of 500 (IGDB's limit): the ranking,
// then the games themselves. A vague date counts at its end: "2026" is 31 Dec 2026, "Q1 2027"
// is 31 Mar 2027.
// Games in early access are on sale already, so Steam's wishlist ranking leaves them out: those
// whose full PC release falls in the range are added, ranked by Steam's top 1000 most played.
export async function popularUpcoming(): Promise<UpcomingGame[]> {
  const { start, end } = calendarRange()
  const [wishlisted, played, leaving] = await Promise.all([
    ranking(MOST_WISHLISTED),
    ranking(MOST_PLAYED),
    igdb<{ game: number }>(
      'release_dates',
      `fields game; where platform = ${PC} & status = ${FULL_RELEASE} & date >= ${Math.floor(start / 1000)} & date < ${Math.floor(end / 1000)} & game.release_dates.status = ${EARLY_ACCESS}; limit ${PAGE};`,
    ),
  ])
  const upcoming = await upcomingAmong(wishlisted)
  const listed = new Set(upcoming.map((g) => g.igdbId))
  const leavingIds = new Set(leaving.map((r) => r.game))
  const earlyAccess = [...played].filter(([id]) => leavingIds.has(id) && !listed.has(id))
  upcoming.push(...(await upcomingAmong(new Map(earlyAccess))))
  return upcoming.sort(byDate)
}

// Steam's top 1000 for one IGDB popularity type: game id → place (1 = first)
async function ranking(type: number) {
  const rows: { game_id: number }[] = []
  for (let offset = 0; offset < POPULAR_MAX; offset += PAGE) {
    rows.push(
      ...(await igdb<{ game_id: number }>(
        'popularity_primitives',
        `fields game_id; where popularity_type = ${type}; sort value desc; limit ${PAGE}; offset ${offset};`,
      )),
    )
  }
  return new Map(rows.map((r, i) => [r.game_id, i + 1]))
}

// The ranked games that have their first PC full release in the calendar's range
async function upcomingAmong(rank: Map<number, number>) {
  const { start, end } = calendarRange()
  const ids = [...rank.keys()]
  const upcoming: UpcomingGame[] = []
  for (let offset = 0; offset < ids.length; offset += PAGE) {
    const games = await igdb<IgdbGame>(
      'games',
      `fields ${GAME_FIELDS}; where id = (${ids.slice(offset, offset + PAGE).join(',')}) & game_type = ${MAIN_GAME_TYPES} & version_parent = null; limit ${PAGE};`,
    )
    for (const game of games) {
      const pc = (game.release_dates ?? [])
        .filter((r) => r.platform === PC && isFullRelease(r) && r.date && r.date * 1000 >= start && r.date * 1000 < end)
        .sort((a, b) => a.date! - b.date!)[0]
      const earlyAccess = (game.release_dates ?? []).some((r) => r.platform === PC && r.status?.name === 'Early Access')
      if (pc) upcoming.push(toUpcoming(game, pc, rank.get(game.id)!, earlyAccess))
    }
  }
  return upcoming
}

// Cover image from IGDB's image server. cover_small is 90 × 128 (the _2x version for sharp screens).
export function coverUrl(coverId: string, size: 'cover_small' | 'cover_big' = 'cover_small') {
  return `https://images.igdb.com/igdb/image/upload/t_${size}_2x/${coverId}.jpg`
}
