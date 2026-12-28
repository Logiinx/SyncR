import { Extension, type Editor, type JSONContent } from '@tiptap/react'
import { compactNumber, plural, t, textKey, type TextKey } from './i18n'
import { Copy, ExternalLink, GlobeOff, Link2Off, Pencil, RectangleHorizontal } from 'lucide-react'
import type { MenuItem } from './ContextMenu'
import { Plugin, PluginKey, Selection, TextSelection, type EditorState } from '@tiptap/pm/state'
import { liveQuery } from 'dexie'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { changed, db } from './db'
import { deviceName } from './device'
import { previewKey } from './sealing'
import { igdbProxyFetch, isComplete, loadConnection } from './igdb'
import { openLink, simplify } from './links'
import { isVideoLink, openLinkOrPlay, playsHere } from './videoLinks'
import { linkTime } from './videoPaste'
import { videoClock } from './videoPositions'
import { read, write } from './localState'
import { shortDate } from './dates'
import { svgIcon, type SvgIconName } from './svgIcons'
import { siteLogo } from './siteLogos'
import { shortTitle } from './videoShortTitle'
import { animationsOn, growOpen, shrinkThen } from './animations'
import { mainDomain } from './mainDomain'
import { LinkCardSelector, type Range } from './selectLinkCards'
import { isTouchScreen } from './useNarrow'

// Link cards: a website link in a note is shown as a small card (title, description, picture),
// so you know what it is without opening it. The page is read by our proxy (/preview in
// proxy/igdb-worker.js: a web page can't read other sites itself) and kept in a cache on this
// device (db.linkPreviews, not synced). Nothing is stored in the note: the card is drawn over
// the link, which stays a normal link (an older app just shows the link).

export interface LinkPreview {
  url: string
  kind: 'github' | 'tweet' | 'reddit' | 'video' | 'page'
  site: string | null
  title: string | null
  description: string | null
  image: string | null
  icon: string | null
  stars?: number | null // github
  language?: string | null // github
  author?: string | null // tweet, reddit ("u/name"), video (its channel)
  handle?: string | null // tweet
  likes?: number | null // tweet
  date?: number | null // tweet, video (released)
  views?: number | null // video (YouTube: only through the owner's key)
  score?: number | null // reddit: votes
  comments?: number | null // reddit (none for a comment)
}

// ---------- Settings (per device) ----------

// off · B one line · C card (two lines) · D large card (Discord-like)
export const CARD_STYLES = { off: textKey('Off'), line: textKey('One line'), card: textKey('Card'), large: textKey('Large card') }
export type CardStyle = keyof typeof CARD_STYLES
// The card shown while the mouse is on a link (PC): off · small (the text the inline card cut) · large
export const HOVER_SIZES = { off: textKey('Off'), small: textKey('Small'), large: textKey('Large') }
export type HoverSize = keyof typeof HOVER_SIZES
// 2+ lines in a row holding only a link card: as today (list), side by side, as chips, or folded
// What a card puts first: who wrote it (the old look) or the post itself, its text and picture
export const CARD_ORDERS = { author: textKey('The author'), post: textKey('The post') }
export type CardOrder = keyof typeof CARD_ORDERS

export const GROUP_STYLES = { list: textKey('List'), grid: textKey('Side by side'), chips: textKey('Chips'), folded: textKey('Folded') }
export type GroupStyle = keyof typeof GROUP_STYLES

export interface LinkPreviewSettings {
  style: CardStyle
  hover: HoverSize
  groups: GroupStyle
  order: CardOrder
  allSites: boolean // every link, or only links to `sites` (and their subdomains)
  sites: string[]
  plain: string[] // addresses shown as plain links ("Show as plain link" in the right-click menu)
}

const SETTINGS_KEY = 'syncr.linkPreviews'
export const DEFAULT_SITES = ['github.com', 'fxtwitter.com', 'x.com', 'twitter.com']
const DEFAULTS: LinkPreviewSettings = { style: 'card', hover: 'large', groups: 'list', order: 'author', allSites: false, sites: DEFAULT_SITES, plain: [] }

// Read on every redraw, so kept in memory
let settings: LinkPreviewSettings | undefined

export function loadLinkPreviewSettings(): LinkPreviewSettings {
  settings ??= { ...DEFAULTS, ...read<Partial<LinkPreviewSettings>>(SETTINGS_KEY, {}) }
  if (!(settings.style in CARD_STYLES)) settings.style = DEFAULTS.style
  if (!(settings.hover in HOVER_SIZES)) settings.hover = DEFAULTS.hover
  if (!(settings.groups in GROUP_STYLES)) settings.groups = DEFAULTS.groups
  if (!(settings.order in CARD_ORDERS)) settings.order = DEFAULTS.order
  return settings
}

export function saveLinkPreviewSettings(change: Partial<LinkPreviewSettings>) {
  settings = { ...loadLinkPreviewSettings(), ...change }
  write(SETTINGS_KEY, settings)
  redrawAll()
  if (SYNCED_FIELDS.some((field) => field in change)) void saveSyncedSites(pickSynced(settings), Date.now())
}

// ---------- Synced part: which links get a card ----------
// The sites, "Cards for" and the "Show as plain link" choices follow you (Settings' "synced" tag);
// the looks stay per device (a phone and a PC differ). localStorage above keeps a copy of all of
// it, so cards show at once on start-up; the database's row (synced like other settings) wins.
// Before this was synced, each device had its own list: the first time a device sees the other
// one's, it joins both (nothing lost; "Cards for": the PC's), then the newest change wins.
const SYNCED_SETTING = 'linkcards' // lower case: Dropbox lists file names in lower case
const SYNCED_FIELDS = ['sites', 'allSites', 'plain'] as const
type SyncedSites = Pick<LinkPreviewSettings, (typeof SYNCED_FIELDS)[number]> & { device?: string }
// Set once this device's own list was joined with the other's (or it had nothing of its own)
const JOINED_KEY = 'syncr.linkSitesJoined'

const pickSynced = ({ sites, allSites, plain }: LinkPreviewSettings): SyncedSites => ({ sites, allSites, plain })
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i])

// What was saved, with the defaults for anything missing or unknown (an older or newer version)
function validSynced(value: unknown): SyncedSites {
  const saved = (value ?? {}) as Partial<SyncedSites>
  const sites = strings(saved.sites)
  return { sites: sites.length ? sites : DEFAULT_SITES, allSites: saved.allSites === true, plain: strings(saved.plain), device: saved.device }
}

async function saveSyncedSites(value: SyncedSites, updatedAt: number) {
  const row = { value: { ...value, device: deviceName() }, updatedAt }
  if (!(await db.settings.update(SYNCED_SETTING, row))) await db.settings.put({ name: SYNCED_SETTING, ...row })
  changed()
}

// Once the database is open: follows the synced row, also when sync brings it from another device
export function followLinkSites() {
  // Nothing of its own to join: an untouched list
  // Once a run, a while after start-up (the notes shown first have marked their cards as used)
  setTimeout(() => void removeUnusedPreviews().catch((e) => console.warn('Removing old link cards failed', e)), 30_000)
  const start = loadLinkPreviewSettings()
  if (!read(JOINED_KEY, false) && sameList(start.sites, DEFAULT_SITES) && !start.allSites && !start.plain.length) write(JOINED_KEY, true)
  liveQuery(() => db.settings.get(SYNCED_SETTING)).subscribe((row) => {
    if (!read(JOINED_KEY, false)) {
      // Not joined yet: no row = this device's list starts it, as old as can be (any real change
      // wins over it); a row from the other device = both lists joined, sent back as the newest
      const own = pickSynced(loadLinkPreviewSettings()) // as it is now, with any change since start-up
      if (!row) return void saveSyncedSites(own, 1)
      const theirs = validSynced(row.value)
      if (theirs.device === deviceName()) return showSynced(theirs)
      const joined = {
        sites: [...new Set([...theirs.sites, ...own.sites])],
        allSites: deviceName() === 'PC' ? own.allSites : theirs.allSites,
        plain: [...new Set([...theirs.plain, ...own.plain])],
      }
      write(JOINED_KEY, true)
      showSynced(joined)
      const same = sameList(joined.sites, theirs.sites) && joined.allSites === theirs.allSites && sameList(joined.plain, theirs.plain)
      if (!same) void saveSyncedSites(joined, Date.now())
      return
    }
    if (row) showSynced(validSynced(row.value))
  })
}

// Shows a synced value, if it differs from what's shown
function showSynced(value: SyncedSites) {
  const now = loadLinkPreviewSettings()
  if (sameList(now.sites, value.sites) && now.allSites === value.allSites && sameList(now.plain, value.plain)) return
  settings = { ...now, sites: value.sites, allSites: value.allSites, plain: value.plain }
  write(SETTINGS_KEY, settings)
  redrawAll()
}

// "https://www.GitHub.com/x, x.com" → ["github.com", "x.com"]
export function parseSites(text: string) {
  const sites = text
    .split(/[\s,;]+/)
    .map((site) => site.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0])
    .filter(Boolean)
  return [...new Set(sites)]
}

// A link gets a card when its text is its address (links with their own text stay as they are)
// and it goes to one of the chosen sites, or to a moment of a video (user, 2026-12-22)
function wantsCard(href: string, text: string, settings: LinkPreviewSettings) {
  return settings.style !== 'off' && simplify(href) === simplify(text) && (forChosenSite(href, settings) || !!momentOf(href)) && !settings.plain.includes(href)
}

// A web link to one of the chosen sites (or any, with "All links")
function forChosenSite(href: string, settings: LinkPreviewSettings) {
  const host = webHost(href)
  return host !== null && (settings.allSites || sitesFor(host, settings.sites).length > 0)
}

// "12:34" for a video's link that starts there, else null
function momentOf(href: string) {
  const seconds = isVideoLink(href) ? linkTime(new URL(href)) : 0
  return seconds > 0 ? videoClock(seconds) : null
}

// A web link's host without "www." (lower case), null for other links
function webHost(href: string) {
  try {
    const url = new URL(href)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

// The listed sites a host belongs to (x.com for m.x.com)
const sitesFor = (host: string, sites: string[]) => sites.filter((site) => host === site || host.endsWith(`.${site}`))

// Settings → Links → Sites, "+ Add": the sites your notes and Board cards link to that aren't
// listed yet, by main domain, most links first. Only links that would get a card count (their
// text is their address).
export async function siteSuggestions(sites: string[]) {
  const [notes, cards] = await Promise.all([db.notes.toArray(), db.cards.toArray()])
  const counts = new Map<string, number>()
  const walk = (node: JSONContent) => {
    const href = node.marks?.find((mark) => mark.type === 'link')?.attrs?.href as string | undefined
    const host = href && node.text && simplify(href) === simplify(node.text) ? webHost(href) : null
    if (host && !sitesFor(host, sites).length) counts.set(mainDomain(host), (counts.get(mainDomain(host)) ?? 0) + 1)
    node.content?.forEach(walk)
  }
  for (const item of [...notes, ...cards.filter((card) => !card.deleted)]) if (item.content) walk(item.content)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([site, links]) => ({ site, links }))
}

// ---------- Cache ----------

const FRESH_FOR = 14 * 24 * 3600_000 // then read again (a repo's description or stars change)
const RETRY_AFTER = 24 * 3600_000 // a page that couldn't be read
const DAY = 24 * 3600_000
const UNUSED_FOR = 60 * DAY // a card not shown for that long is removed (shown again: read again)
// Raised when the proxy's answers change: older cards are read again (shown meanwhile)
const CACHE_VERSION = 3

// A Twitch video's or clip's empty page, from before the proxy asked Twitch itself: only "Twitch" and
// its slogan
const isTwitchPage = (preview: LinkPreview) => preview.kind === 'page' && preview.site === 'Twitch' && preview.title === 'Twitch'
// A card with something missing, asked again each day like a failed one: no title (YouTube's empty
// pages, the same way), Twitch's empty page, or no picture (a stream still live: it comes at the end)
const isUnfinished = (preview: LinkPreview | null) => !preview?.title || isTwitchPage(preview) || (preview.kind === 'video' && !preview.image)

// In memory: undefined = not asked yet, null = no card (the link stays a link)
const previews = new Map<string, LinkPreview | null>()
const asking = new Set<string>()
const views = new Set<EditorView>()

// At most 6 pages read at once, in the order asked (top of the note first): a note full of new
// links doesn't flood GitHub or fxtwitter (they may refuse a burst) or the phone's connection
const AT_ONCE = 6
let reading = 0
const waiting: (() => void)[] = []

async function readPage(url: string) {
  // A finished read hands its place straight to the next one waiting
  if (reading >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve))
  else reading++
  try {
    return await igdbProxyFetch('preview', JSON.stringify({ url }), 15_000)
  } finally {
    const next = waiting.shift()
    if (next) next()
    else reading--
  }
}

function redrawAll() {
  for (const view of views) view.dispatch(view.state.tr.setMeta(key, {}).setMeta('addToHistory', false))
}

// Cards arriving one after another: one redraw for all those that arrived within 50 ms
let redrawTimer: number | undefined
function redrawSoon() {
  redrawTimer ??= window.setTimeout(() => {
    redrawTimer = undefined
    redrawAll()
  }, 50)
}

// Links seen before the proxy was set up (or synced to this device): asked again once it is
const noProxy = new Set<string>()
let watchingProxy = false
function waitForProxy(url: string) {
  noProxy.add(url)
  if (watchingProxy) return
  watchingProxy = true
  liveQuery(loadConnection).subscribe((connection) => {
    if (!isComplete(connection) || noProxy.size === 0) return
    const urls = [...noProxy]
    noProxy.clear()
    for (const url of urls) void ask(url)
  })
}

// Links that got no answer (offline, the proxy busy): plain meanwhile, asked again once back online,
// or after 10 minutes, then 20, 40…
const RETRY_FIRST = 10 * 60_000
const unanswered = new Set<string>()
let retryAfter = RETRY_FIRST
let retryTimer: number | undefined
let watchingOnline = false
function askLater(url: string) {
  if (!previews.has(url)) previews.set(url, null)
  unanswered.add(url)
  retryTimer ??= window.setTimeout(() => {
    retryAfter *= 2
    askUnanswered()
  }, retryAfter)
  if (watchingOnline) return
  watchingOnline = true
  window.addEventListener('online', () => {
    retryAfter = RETRY_FIRST
    askUnanswered()
  })
}

function askUnanswered() {
  window.clearTimeout(retryTimer)
  retryTimer = undefined
  const urls = [...unanswered]
  unanswered.clear()
  for (const url of urls) void ask(url)
}

// Removes the cards not shown for UNUSED_FOR (links removed, old notes): they'd pile up forever.
// By when it was last shown, not read: a proxy down for weeks mustn't lose the cards still in use.
export async function removeUnusedPreviews() {
  const old = Date.now() - UNUSED_FOR
  const rows = await db.linkPreviews.toArray()
  const unused = rows.filter((row) => (row.usedAt ?? row.fetchedAt) < old).map((row) => row.url)
  if (unused.length) await db.linkPreviews.bulkDelete(unused)
}

async function ask(url: string) {
  if (asking.has(url)) return
  asking.add(url)
  try {
    const key = await previewKey(url)
    const row = await db.linkPreviews.get(key)
    if (row) {
      previews.set(url, row.preview)
      redrawSoon()
      if (Date.now() - (row.usedAt ?? 0) > DAY) void db.linkPreviews.update(key, { usedAt: Date.now() })
      const fresh = Date.now() - row.fetchedAt < (isUnfinished(row.preview) ? RETRY_AFTER : FRESH_FOR)
      if (fresh && row.version === CACHE_VERSION) return
    }
    // No proxy set up: plain links, asked again once it is
    if (!isComplete(await loadConnection())) {
      waitForProxy(url)
      return void (row || previews.set(url, null))
    }
    const response = await readPage(url)
    // An older proxy without /preview (404) or a hiccup
    if (!response.ok) {
      console.warn(`Link card not read (${response.status})`) // i18n-ok
      return askLater(url)
    }
    const answer = await response.json()
    const preview: LinkPreview | null = answer.error ? null : answer
    // Keep an older card rather than replacing it with nothing (unless it says nothing either, or the
    // proxy changed since)
    if (!preview && row?.preview && !isTwitchPage(row.preview) && row.version === CACHE_VERSION) return
    await db.linkPreviews.put({ url: key, preview, fetchedAt: Date.now(), usedAt: Date.now(), version: CACHE_VERSION })
    previews.set(url, preview)
    redrawSoon()
  } catch (e) {
    console.warn('Link card not read', e)
    askLater(url) // offline
  } finally {
    asking.delete(url)
  }
}

// ---------- Drawing ----------

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string | null) {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}

// A picture that falls back to the next address, then to an empty gray square
function picture(className: string, sources: (string | null)[]) {
  const box = element('span', className)
  const next = () => {
    const source = sources.shift()
    if (source === undefined) {
      box.replaceChildren()
      return
    }
    if (!source) return next()
    const image = document.createElement('img')
    image.alt = ''
    image.referrerPolicy = 'no-referrer'
    image.draggable = false
    image.onerror = next
    image.src = source
    box.replaceChildren(image)
  }
  next()
  return box
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '')

const count = compactNumber

// "Cards start with: The post" (setting): a tweet's text leads and its writer follows, dim. Only tweets with text.
const postFirst = () => loadLinkPreviewSettings().order === 'post'
const textFirst = (preview: LinkPreview) => postFirst() && preview.kind === 'tweet' && !!preview.description
// "Name @handle"
const byline = (preview: LinkPreview) => `${preview.author ?? ''}${preview.handle ? ` @${preview.handle}` : ''}`.trim()

// A Twitch title without the chat !commands at its end, as in the Video tab and on a moments card
const videoTitle = ({ kind, site, title }: LinkPreview) =>
  kind === 'video' && site === 'Twitch' && title ? shortTitle({ platform: 'twitch', title }) : title

// What every style shows, from the preview: title and site
function parts(href: string, preview: LinkPreview) {
  const tweet = preview.kind === 'tweet'
  return {
    title: (textFirst(preview) ? preview.description : tweet && preview.handle ? byline(preview) : videoTitle(preview)) ?? href,
    site: preview.site ?? hostOf(href),
  }
}

// The dim line of extras (a moment of a video: its time leads them), "first · stars · language · likes · date", for Reddit
// "first · u/name · votes · comments"; null when there are none.
// Stars, likes, votes and comments: a filled icon and the number, like a game's rating.
function extrasLine(href: string, preview: LinkPreview, first?: string | HTMLElement) {
  const items: (string | HTMLElement)[] = first ? [first] : []
  const moment = momentOf(href)
  if (moment) items.push(moment)
  // A YouTube or Twitch video: "channel · date · 👁 views" (user's order)
  if (preview.kind === 'video') return dotLine([...items, ...videoExtras(preview)])
  if (preview.stars != null) items.push(counted('star', preview.stars, '{count} star', '{count} stars'))
  if (preview.language) items.push(preview.language)
  if (preview.likes != null) items.push(counted('heart', preview.likes, '{count} like', '{count} likes'))
  if (preview.kind === 'reddit' && preview.author) items.push(author(preview.author))
  if (preview.score != null) items.push(counted('arrowBigUp', preview.score, '{count} vote', '{count} votes'))
  if (preview.comments != null) items.push(counted('messageSquare', preview.comments, '{count} comment', '{count} comments'))
  if (preview.date) items.push(shortDate(preview.date))
  return dotLine(items)
}

// A video's channel, release date and views (an open eye: a filled one reads as a blob)
function videoExtras(preview: LinkPreview) {
  const items: (string | HTMLElement)[] = []
  if (preview.author) items.push(author(preview.author))
  if (preview.date) items.push(shortDate(preview.date))
  if (preview.views != null) {
    const views = counted('eye', preview.views, '{count} view', '{count} views')
    views.classList.add('outline')
    items.push(views)
  }
  return items
}

// The channel or writer in a dim line: bright and semi-bold, like the Video tab's hover cards
const author = (name: string) => element('span', 'card-author', name)

// A dim line of items with " · " between them; null when there are none
function dotLine(items: (string | HTMLElement)[]) {
  if (items.length === 0) return null
  const line = element('span', 'link-card-line')
  items.forEach((item, i) => (i ? line.append(' · ', item) : line.append(item)))
  return line
}

function counted(icon: SvgIconName, n: number, one: TextKey, other: TextKey) {
  const node = element('span', 'link-card-count', count(n))
  node.insertAdjacentHTML('afterbegin', svgIcon(icon, 12))
  node.setAttribute('aria-label', plural(n, one, other, { count: count(n) }))
  return node
}

// A small icon's pictures: GitHub: the repo owner's picture, like style C; else the site's icon.
// The post first: the other way round (the page's or post's picture; GitHub's only one is its owner).
const iconSources = (preview: LinkPreview) =>
  (preview.kind === 'github') !== postFirst() ? [preview.image, preview.icon] : [preview.icon, preview.image]
// Style C's picture: the page's or post's, else the icon. The post first: GitHub's icon, not its owner.
const pictureSources = (preview: LinkPreview) =>
  preview.kind === 'github' && postFirst() ? [preview.icon, preview.image] : [preview.image, preview.icon]

// B: one line as high as the text: icon, title, dim description
function lineCard(href: string, preview: LinkPreview) {
  const { title } = parts(href, preview)
  const root = element('span', 'link-card link-card-line-style')
  const label = textFirst(preview) ? title : preview.kind === 'tweet' && preview.handle ? `@${preview.handle}` : title
  root.append(picture('link-card-icon', iconSources(preview)), element('span', 'link-card-title', label))
  const byWriter = textFirst(preview) || preview.kind === 'video'
  const after = textFirst(preview) ? (preview.handle ? `@${preview.handle}` : preview.author) : preview.kind === 'video' ? preview.author : preview.description
  const rest = [momentOf(href), after && (byWriter ? author(after) : after)].filter((item) => !!item) as (string | HTMLElement)[]
  if (rest.length) {
    const line = dotLine(rest)!
    line.prepend('· ')
    root.append(line)
  }
  return root
}

// C: picture on the left, title, then "site · description"
function twoLineCard(href: string, preview: LinkPreview) {
  const { title, site } = parts(href, preview)
  const root = element('span', 'link-card')
  const text = element('span', 'link-card-text')
  text.append(element('span', 'link-card-title', title))
  // A video: "channel · date · 👁 views" in place of the site
  const moment = momentOf(href)
  const start = moment ? [moment] : [] // "12:34 · channel · date"
  const video = preview.kind === 'video' ? dotLine([...start, ...videoExtras(preview)]) : null
  const line = textFirst(preview) ? author(byline(preview)) : preview.description ? `${site} · ${preview.description}` : site
  const second = video ?? element('span', 'link-card-line')
  if (!video) second.append(...start.map((time) => `${time} · `), line)
  // A known site's logo leads the second line, unless the picture already is the site's icon
  // (a tweet's icon is its writer's picture)
  const sources = pictureSources(preview)
  const siteIcon = preview.kind !== 'tweet' && !!preview.icon && sources.find(Boolean) === preview.icon
  if (!siteIcon) second.insertAdjacentHTML('afterbegin', siteLogo(href))
  text.append(second)
  root.append(picture('link-card-picture', sources), text)
  return root
}

// D: like Discord: site with its icon, title, description (3 lines), extras, big picture.
// GitHub's picture is the owner's avatar: not shown big.
function largeCard(href: string, preview: LinkPreview) {
  const { title, site } = parts(href, preview)
  const root = element('span', 'link-card link-card-large')
  const head = element('span', 'link-card-site')
  head.append(picture('link-card-icon', [preview.icon]), element('span', 'link-card-site-name', site))
  // The post first: the text (3 lines) in place of the title, the writer leading the extras
  const first = textFirst(preview)
  root.append(head)
  if (!first) root.append(element('span', 'link-card-title', title))
  if (preview.description) root.append(element('span', 'link-card-description', preview.description))
  const writer = first && byline(preview)
  const extras = extrasLine(href, preview, writer ? author(writer) : undefined)
  if (extras) root.append(extras)
  if (preview.image && preview.kind !== 'github') {
    const image = picture('link-card-image', [preview.image])
    root.append(image)
  }
  return root
}

// Chips (link groups): icon and a short title, side by side
function chipCard(href: string, preview: LinkPreview) {
  const { title } = parts(href, preview)
  const root = element('span', 'link-card link-card-line-style link-card-chip')
  const tweet = preview.kind === 'tweet' && preview.handle
  const label = textFirst(preview) ? title : tweet ? `@${preview.handle}${preview.description ? ` · ${preview.description}` : ''}` : title
  const moment = momentOf(href)
  root.append(picture('link-card-icon', iconSources(preview)), element('span', 'link-card-title', moment ? `${moment} · ${label}` : label))
  return root
}

const BUILDERS = { line: lineCard, card: twoLineCard, large: largeCard, chip: chipCard }
type Builder = keyof typeof BUILDERS

function card(view: EditorView, href: string, preview: LinkPreview, style: Builder) {
  const root = BUILDERS[style](href, preview)
  root.contentEditable = 'false'
  root.dataset.href = href
  // The hover card shows the address; without it, the browser's own tooltip
  if (loadLinkPreviewSettings().hover === 'off') root.title = href
  // The card isn't a part of the text: a click opens the link, and doesn't move the cursor.
  // Dragging the mouse from it selects (selectLinkCards.ts).
  root.addEventListener('mousedown', (event) => {
    event.preventDefault()
    selectors.get(view)?.pressCard(event, root)
  })
  root.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (event.detail <= 1) openLinkOrPlay(href) // a double-click opens it once
  })
  return root
}

// An empty image (the editor's own "separator" look: no size, no border) behind a card
function caretSpot() {
  const spot = document.createElement('img')
  spot.className = 'ProseMirror-separator'
  spot.alt = ''
  return spot
}

// A short key per preview for the widgets (a new preview object = a new key): cheaper than
// writing the whole preview out on every redraw
const previewIds = new WeakMap<LinkPreview, number>()
let lastPreviewId = 0
function previewId(preview: LinkPreview) {
  let id = previewIds.get(preview)
  if (id === undefined) previewIds.set(preview, (id = ++lastPreviewId))
  return id
}

// ---------- Hover card (PC) ----------

// The hover card for a link (links.ts shows it in place of the address tooltip), or null: hover
// cards off, not a chosen site, or not read yet (then it's read now, ready for the next hover).
// Links with their own text get one too: their card isn't shown in the note.
export function hoverCard(href: string, onInlineCard: boolean) {
  const settings = loadLinkPreviewSettings()
  if (settings.hover === 'off' || !(forChosenSite(href, settings) || momentOf(href))) return null
  // A large card in the note already shows everything
  if (onInlineCard && settings.style === 'large') return null
  if (!previews.has(href)) void ask(href)
  const preview = previews.get(href)
  if (!preview) return null
  if (settings.hover === 'large') {
    const root = largeCard(href, preview)
    root.classList.add('link-hover-card')
    root.append(element('span', 'link-card-address', href))
    return root
  }
  // Small: title, the whole description, the address
  const { title, site } = parts(href, preview)
  const root = element('span', 'link-card link-card-small link-hover-card')
  if (textFirst(preview)) {
    const writer = element('span', 'link-card-line')
    writer.append(author(byline(preview)))
    root.append(element('span', 'link-card-description', preview.description!), writer)
  } else {
    root.append(element('span', 'link-card-title', title))
    if (preview.description) root.append(element('span', 'link-card-description', preview.description))
    else root.append(extrasLine(href, preview, site)!)
  }
  root.append(element('span', 'link-card-address', href))
  return root
}

// ---------- Right-click menu ----------

// The link's own items for a right-click (long press) on a link card or on a link shown plain by
// "Show as plain link", or on any video link that plays in SyncR's player; null elsewhere (the
// normal menu stays). canEdit: the text can be edited
// now (a Board card only while editing it). header: the card's title and address.
export function linkMenu(editor: Editor, target: HTMLElement, canEdit: boolean) {
  const card = target.closest<HTMLElement>('.link-card')
  const link = target.closest<HTMLElement>('a[href]')
  const href = card?.dataset.href ?? link?.getAttribute('href')
  if (!href || !editor.view.dom.contains(card ?? link)) return null
  const settings = loadLinkPreviewSettings()
  // A video link's click plays it in SyncR's player: the browser stays one right-click away, also
  // on a plain link in the text (which otherwise keeps the normal menu)
  const plays = playsHere(href)
  const shownPlain = !card && settings.plain.includes(href)
  // A link that should be a card but whose page couldn't be read (a file download, a page that
  // refuses the proxy, offline): its menu says why, rather than the browser's menu
  const unread = !card && wantsCard(href, link?.textContent ?? '', settings) && previews.has(href) && !previews.get(href)
  const site = siteItem(href, card || unread ? null : (link?.textContent ?? ''), settings)
  if (!card && !shownPlain && !plays && !site && !unread) return null
  const items: MenuItem[] = [{ label: t('Copy link'), icon: Copy, onClick: () => void navigator.clipboard.writeText(href) }]
  if (unread) items.push({ label: t('No card: its page can’t be read'), icon: RectangleHorizontal, disabled: true, divider: true, hint: t('A file download, for example') })
  if (card) {
    const end = editor.view.posAtDOM(card, 0) // the card sits at its link's end
    items.push({
      label: t('Edit link'),
      icon: Pencil,
      disabled: !canEdit,
      hint: canEdit ? undefined : t('While editing'),
      onClick: () => editLink(editor, end, href),
    })
  }
  if (card || shownPlain) items.push(
    card
      ? { label: t('Show as plain link'), icon: Link2Off, divider: true, onClick: () => saveLinkPreviewSettings({ plain: [...settings.plain, href] }) }
      : { label: t('Show as card'), icon: RectangleHorizontal, divider: true, onClick: () => saveLinkPreviewSettings({ plain: settings.plain.filter((h) => h !== href) }) },
  )
  if (site) items.push({ ...site, divider: !card && !shownPlain && !unread })
  // Opening elsewhere last, after its own actions, like every menu's "Open in …" (no line of its own)
  if (plays) items.push({ label: t('Open in browser'), icon: ExternalLink, onClick: () => openLink(href) })
  const preview = previews.get(href)
  return { items, header: { title: (preview && parts(href, preview).title) || href, subtitle: preview ? href : undefined } }
}

// The site's own item, while cards are only for the listed sites: on a plain link that would be a card if
// its site were listed (its text is its address), "Show cards for youtube.com" adds the main site; on a card,
// "No cards for x.com" takes its site off the list (not the last one: an empty list means the default
// sites). text: the plain link's text, null on a card (or a link that should be one but can't be read).
function siteItem(href: string, text: string | null, settings: LinkPreviewSettings): MenuItem | null {
  const host = webHost(href)
  if (!host || settings.allSites || (settings.style === 'off' && settings.hover === 'off')) return null
  const listed = sitesFor(host, settings.sites)
  if (text === null) {
    if (!listed.length) return null
    const last = listed.length === settings.sites.length
    return {
      label: t('No cards for {site}', { site: listed[0] }),
      icon: GlobeOff,
      disabled: last,
      hint: last ? t('The only site in the list') : undefined,
      onClick: () => saveLinkPreviewSettings({ sites: settings.sites.filter((s) => !listed.includes(s)) }),
    }
  }
  if (listed.length || simplify(href) !== simplify(text) || settings.plain.includes(href)) return null
  const site = mainDomain(host)
  return {
    label: t('Show cards for {site}', { site }),
    icon: RectangleHorizontal,
    onClick: () => saveLinkPreviewSettings({ sites: [...settings.sites, site] }),
  }
}

// The cursor at the end of the link: its address shows instead of the card, ready to edit
function editLink(editor: Editor, end: number, href: string) {
  const link = findLinks(editor.state).find((l) => l.to === end && l.href === href)
  if (link) editor.chain().focus().setTextSelection(link.to).setMeta(key, { reveal: link.from }).run()
}

interface PluginState {
  set: DecorationSet
  lines: { from: number; to: number; link: { from: number; to: number } }[] // lines holding only a link card
  shown: { from: number; to: number; link: number }[] // cards drawn: where the cursor sits beside each, its link's start
  revealed: number | null // the link showing its address while the cursor is beside it (its start)
  focused: boolean
  opened: Set<string> // folded link groups opened in this editor (first link's address)
}

const key = new PluginKey<PluginState>('linkPreviews')

// Links in the note: from, to, address, text (one link can be several pieces of text, e.g. part bold).
// Kept per version of the note: moving the cursor doesn't look through the whole note again.
type FoundLink = { from: number; to: number; href: string; text: string }
const linksOf = new WeakMap<EditorState['doc'], FoundLink[]>()

function findLinks(state: EditorState) {
  let links = linksOf.get(state.doc)
  if (!links) linksOf.set(state.doc, (links = readLinks(state)))
  return links
}

function readLinks(state: EditorState) {
  const links: FoundLink[] = []
  state.doc.descendants((node, pos) => {
    if (!node.isText) return
    const href = node.marks.find((mark) => mark.type.name === 'link')?.attrs.href as string | undefined
    const last = links[links.length - 1]
    if (href && last && last.to === pos && last.href === href) {
      last.to = pos + node.nodeSize
      last.text += node.text
    } else if (href) links.push({ from: pos, to: pos + node.nodeSize, href, text: node.text ?? '' })
  })
  return links
}

// A line holding only a link card (spaces around it allowed): the parts of a link group
interface CardLine {
  link: ReturnType<typeof findLinks>[number]
  preview: LinkPreview
  from: number // the line (paragraph) itself
  to: number
}

// Lines next to each other (the next starts where the previous ends), 2 or more
function findGroups<Line extends { from: number; to: number }>(lines: Line[]) {
  const groups: Line[][] = []
  for (const line of lines) {
    const last = groups[groups.length - 1]
    if (last && last[last.length - 1].to === line.from) last.push(line)
    else groups.push([line])
  }
  return groups.filter((group) => group.length > 1)
}

// A click on a folded group's line: its lines grow open or shrink shut and its arrow turns, like
// a section's. Folding it with the cursor inside: the cursor goes below the group (above it at
// the note's end), or it would keep it open.
function toggleGroup(view: EditorView, summary: HTMLElement, groupKey: string, open: boolean) {
  if (summary.classList.contains('busy')) return // still shrinking
  const lines = key.getState(view.state)?.lines ?? []
  const start = view.posAtDOM(summary, 0)
  const groupLines: number[] = [] // where each of its lines starts
  let end = start
  for (let line = lines.find((l) => l.from === end); line; line = lines.find((l) => l.from === end)) {
    groupLines.push(line.from)
    end = line.to
  }
  const lineElements = () => groupLines.map((pos) => view.nodeDOM(pos)).filter((el) => el instanceof HTMLElement)

  const toggle = () => {
    if (view.isDestroyed) return
    const tr = view.state.tr.setMeta(key, { toggle: groupKey, open }).setMeta('addToHistory', false)
    const { from, to } = view.state.selection
    if (open && to >= start && from <= end) {
      const outside = Selection.findFrom(tr.doc.resolve(end), 1, true) ?? Selection.findFrom(tr.doc.resolve(start), -1, true)
      if (outside) tr.setSelection(outside)
    }
    view.dispatch(tr)
    // The new line (a widget is made again) turns its arrow from where the old one was
    const arrow = [...view.dom.querySelectorAll('.link-group-summary')].find((el) => view.posAtDOM(el, 0) === start)?.querySelector('svg')
    if (arrow && animationsOn()) {
      const angles = [{ transform: 'rotate(0deg)' }, { transform: 'rotate(90deg)' }]
      arrow.animate(open ? angles.reverse() : angles, { duration: 150 }) // as a section's (index.css)
    }
  }
  if (!open) {
    toggle()
    lineElements().forEach(growOpen)
    return
  }
  summary.classList.add('busy')
  shrinkThen(lineElements(), toggle)
}

// A folded group's lines are hidden: opens the one around this place, if any (a search result)
export function openLinkGroupAt(view: EditorView, pos: number) {
  if (loadLinkPreviewSettings().groups !== 'folded') return
  const state = key.getState(view.state)
  const group = state && findGroups(state.lines).find((lines) => lines[0].from <= pos && pos <= lines[lines.length - 1].to)
  const first = group && findLinks(view.state).find((link) => link.from === group[0].link.from)
  if (!first || state.opened.has(first.href)) return
  view.dispatch(view.state.tr.setMeta(key, { toggle: first.href, open: false }).setMeta('addToHistory', false))
}

// "▸ icons · 6 links": a folded group's line; a click opens or closes it
function groupSummary(view: EditorView, group: CardLine[], open: boolean, toggle: () => void) {
  const root = element('div', `link-group-summary${open ? ' open' : ''}`)
  root.contentEditable = 'false'
  root.innerHTML = CHEVRON
  for (const { preview } of group.slice(0, 8)) root.append(picture('link-card-icon', iconSources(preview)))
  root.append(element('span', 'link-group-count', plural(group.length, '{n} link', '{n} links')))
  root.addEventListener('mousedown', (event) => {
    event.preventDefault()
    selectors.get(view)?.pressCard(event, root)
  })
  root.addEventListener('click', toggle)
  return root
}

const CHEVRON = svgIcon('chevronRight', 14) // the same as a section's

// Selecting cards with the mouse, for each editor on screen
const selectors = new WeakMap<EditorView, LinkCardSelector>()

// The text a card, or a folded group's line (all its links), stands for
function rangeOfCard(view: EditorView, card: HTMLElement): Range | null {
  const state = key.getState(view.state)
  if (!state) return null
  const at = view.posAtDOM(card, 0)
  if (card.classList.contains('link-group-summary')) {
    const group = findGroups(state.lines).find((lines) => lines[0].from === at)
    return group ? { from: group[0].from + 1, to: group[group.length - 1].to - 1 } : null
  }
  return state.shown.find((c) => c.from < at && at <= c.to) ?? null // the card sits at its link's end
}

// focused: the cursor only shows a link's address while the text is being edited (a Board card
// that isn't, or a note after clicking elsewhere, keeps its cursor at the end).
// opened: the folded groups opened in this editor.
// revealed: the link whose address shows though the cursor is only beside it (stepped in with an
// arrow key, "Edit link"). Otherwise the cursor beside a card keeps the card: a click there puts
// the cursor next to it to type or delete it, without the address taking its place mid-click.
function decorations(state: EditorState, focused: boolean, opened: Set<string>, revealed: number | null) {
  const settings = loadLinkPreviewSettings()
  const { from: selFrom, to: selTo } = state.selection
  const near = (from: number, to: number) => selTo >= from && selFrom <= to
  const touches = (from: number, to: number) => focused && near(from, to)
  const inside = (from: number, to: number) => selTo > from && selFrom < to
  // Selected whole: it stays a card, tinted (user, 2026-12-25). Not on a touch screen, whose
  // selection handles and keyboard need the text itself: the address shows there.
  const whole = (from: number, to: number) => focused && !state.selection.empty && selFrom <= from && selTo >= to && !isTouchScreen()
  const editing = (from: number, to: number) =>
    focused && ((inside(from, to) && !whole(from, to)) || (from === revealed && near(from, to)))
  // Still revealed while the cursor stays at or in that link; the cursor inside a link reveals it
  const links = findLinks(state)
  const keep =
    links.find((l) => l.from === revealed && near(l.from, l.to)) ??
    (focused && state.selection.empty ? links.find((l) => inside(l.from, l.to)) : undefined)
  const found: Decoration[] = []
  const shown: PluginState['shown'] = []
  const edges = new Map<number, { from: number; to: number }>() // link start → its line, spaces hidden

  // Links that get a card, and the lines that hold nothing else
  const cards: { link: ReturnType<typeof findLinks>[number]; preview: LinkPreview }[] = []
  const lines: CardLine[] = []
  for (const link of links) {
    if (!wantsCard(link.href, link.text, settings)) continue
    if (!previews.has(link.href)) void ask(link.href)
    const preview = previews.get(link.href)
    if (!preview) continue
    cards.push({ link, preview })
    const $from = state.doc.resolve(link.from)
    const [start, end] = [$from.start(), $from.end()]
    const alone =
      $from.parent.type.name === 'paragraph' &&
      !state.doc.textBetween(start, link.from).trim() &&
      !state.doc.textBetween(link.to, end).trim()
    if (alone) lines.push({ link, preview, from: $from.before(), to: $from.after() })
  }

  // Link groups: how each of their links is drawn
  const inGroup = new Map<string, Builder | null>() // "from" of the link → its look (null: hidden)
  if (settings.groups !== 'list') {
    for (const group of findGroups(lines)) {
      const groupKey = group[0].link.href
      if (settings.groups === 'folded') {
        // The cursor inside opens it (an undo, a search result)
        // (Selected whole, it stays as it is, tinted)
        const selected = whole(group[0].link.from, group[group.length - 1].link.to)
        const open = opened.has(groupKey) || (touches(group[0].from, group[group.length - 1].to) && !selected)
        if (selected) found.push(Decoration.node(group[0].from, group[0].to, { class: 'link-group-selected' }))
        found.push(
          Decoration.widget(group[0].from, (view) => {
            const summary: HTMLElement = groupSummary(view, group, open, () => toggleGroup(view, summary, groupKey, open))
            return summary
          }, { key: `group|${open}|${settings.order}|${group.map((line) => line.link.href).join(' ')}`, side: -1, ignoreSelection: true }),
        )
        if (!open) for (const line of group) {
          found.push(Decoration.node(line.from, line.to, { class: 'link-group-hidden' }))
          inGroup.set(String(line.link.from), null)
        }
        continue
      }
      const look: Builder = settings.groups === 'grid' ? 'card' : 'chip'
      for (const line of group) {
        found.push(Decoration.node(line.from, line.to, { class: `link-group-item link-group-${settings.groups}` }))
        inGroup.set(String(line.link.from), look)
        // Spaces around the link would take room next to the card
        if (!editing(line.link.from, line.link.to)) {
          if (line.from + 1 < line.link.from) found.push(Decoration.inline(line.from + 1, line.link.from, { class: 'link-carded' }))
          if (line.link.to < line.to - 1) found.push(Decoration.inline(line.link.to, line.to - 1, { class: 'link-carded' }))
          edges.set(line.link.from, { from: line.from + 1, to: line.to - 1 })
        }
      }
    }
  }

  for (const { link, preview } of cards) {
    const look = inGroup.has(String(link.from)) ? inGroup.get(String(link.from)) : (settings.style as Builder)
    // Hidden in a folded group, or the link being edited: the address, so it can be edited
    if (!look || editing(link.from, link.to)) continue
    // After the hidden address, so the cursor at the link's end shows after the card. The browser
    // draws no cursor right behind a card: an invisible image after it gives the cursor a place.
    found.push(
      Decoration.widget(link.to, (view) => card(view, link.href, preview, look), { key: `${look}|${settings.hover}|${settings.order}|${link.href}|${previewId(preview)}`, side: -1, ignoreSelection: true }),
      Decoration.widget(link.to, caretSpot, { key: 'caret-spot', side: -1, raw: true }),
      Decoration.inline(link.from, link.to, { class: whole(link.from, link.to) ? 'link-carded link-selected' : 'link-carded' }),
    )
    shown.push({ ...(edges.get(link.from) ?? link), link: link.from })
  }
  return {
    set: DecorationSet.create(state.doc, found),
    lines: lines.map(({ from, to, link }) => ({ from, to, link: { from: link.from, to: link.to } })),
    shown,
    revealed: keep?.from ?? null,
  }
}

// The cursor beside a card: Backspace (after it) or Delete (before it) removes the whole link,
// and an arrow key towards it shows its address, ready to edit (the next one moves into it)
function keyBesideCard(view: EditorView, event: KeyboardEvent) {
  const { selection } = view.state
  if (!selection.empty || event.shiftKey || event.altKey || event.metaKey) return false
  const pos = selection.from
  const shown = key.getState(view.state)?.shown ?? []
  const after = shown.find((c) => c.to === pos)
  const before = shown.find((c) => c.from === pos)
  const remove = event.key === 'Backspace' ? after : event.key === 'Delete' ? before : undefined
  if (remove) {
    view.dispatch(view.state.tr.delete(remove.from, remove.to).scrollIntoView())
    return true
  }
  const reveal = event.ctrlKey ? undefined : event.key === 'ArrowLeft' ? after : event.key === 'ArrowRight' ? before : undefined
  if (!reveal) return false
  view.dispatch(view.state.tr.setMeta(key, { reveal: reveal.link }).setMeta('addToHistory', false))
  return true
}

// The arrow keys into a line holding only a card: the browser finds no place for the cursor
// there (side by side in a grid or chips, it skips the whole group), so the editor moves it.
// To the link's end going back, its start going forward: the address shows, ready to edit.
const ARROWS: Record<string, 'left' | 'right' | 'up' | 'down'> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

function arrowIntoCardLine(view: EditorView, event: KeyboardEvent) {
  const direction = ARROWS[event.key]
  if (!direction || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return false
  const { selection, doc } = view.state
  // Not in a line of text (e.g. a gap cursor before a table): nothing to do here
  if (!selection.empty || !selection.$from.parent.isTextblock || !view.endOfTextblock(direction)) return false
  const back = direction === 'left' || direction === 'up'
  const $from = selection.$from
  const edge = back ? $from.before() : $from.after()
  const line = key.getState(view.state)?.lines.find((l) => (back ? l.to === edge : l.from === edge))
  if (!line) return false
  const target = back ? line.link.to : line.link.from
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, target)).setMeta(key, { reveal: line.link.from }).scrollIntoView())
  return true
}

export const LinkPreviews = Extension.create({
  name: 'linkPreviews',

  addProseMirrorPlugins() {
    return [
      new Plugin<PluginState>({
        key,
        state: {
          init: (_, state) => ({ ...decorations(state, false, new Set(), null), focused: false, opened: new Set() }),
          apply: (tr, old, _oldState, state) => {
            const meta = tr.getMeta(key) as { focused?: boolean; toggle?: string; open?: boolean; reveal?: number } | undefined
            // The cursor only changes what's drawn while the text is being edited (focused)
            if (!tr.docChanged && !meta && (!tr.selectionSet || !old.focused)) return old
            const focused = meta?.focused ?? old.focused
            let opened = old.opened
            if (meta?.toggle) {
              // open: as the group was shown when clicked (also when the cursor opened it)
              opened = new Set(opened)
              if (meta.open) opened.delete(meta.toggle)
              else opened.add(meta.toggle)
            }
            const revealed = meta?.reveal ?? (old.revealed === null ? null : tr.mapping.map(old.revealed))
            return { ...decorations(state, focused, opened, revealed), focused, opened }
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.set,
          handleKeyDown: (view, event) => keyBesideCard(view, event) || arrowIntoCardLine(view, event),
          createSelectionBetween: (view, $anchor) => selectors.get(view)?.between($anchor) ?? null,
          handleDOMEvents: {
            mousedown: (view, event) => (selectors.get(view)?.pressText(event), false),
            focus: (view) => (view.dispatch(view.state.tr.setMeta(key, { focused: true }).setMeta('addToHistory', false)), false),
            blur: (view) => (view.dispatch(view.state.tr.setMeta(key, { focused: false }).setMeta('addToHistory', false)), false),
          },
        },
        view: (view) => {
          views.add(view)
          const selector = new LinkCardSelector(view, (card) => rangeOfCard(view, card))
          selectors.set(view, selector)
          return { destroy: () => (views.delete(view), selector.stop()) }
        },
      }),
    ]
  },
})
