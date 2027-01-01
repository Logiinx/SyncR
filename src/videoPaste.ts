import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { alertMarkId, changed, db } from './db'
import { t } from './i18n'
import { saveQueuedNote, type QueuedNote } from './queuedNote'
import { addOrFindVideo, markOpened, setWatched } from './video'
import { addPlaylist } from './videoPlaylists'
import { loadPlayerSettings, playVideo, type PlayableVideo } from './videoPlayer'
import { resumePosition, savePosition } from './videoPositions'
import { backInQueue, inQueue, leaveQueue, queueFirst, queueNow, queueStarted } from './videoQueue'
import { isPcApp } from './platform'

// A link pasted in the Video tab (Ctrl+V) or copied before the global shortcut: a video goes in
// To watch and goes first in the Queue (or plays at once: Video settings → Player), a playlist
// is added, a channel opens Add a follow filled in.

// What happened, for the Video tab to show it
export type PastedLink =
  | { kind: 'video'; followId: string; added: boolean }
  | { kind: 'queued'; video: PlayableVideo; playlistId?: string; channel: string; channelIcon: string | null; already: boolean; undo: () => Promise<void> }
  | { kind: 'playlist'; playlistId: string }
  | { kind: 'channel'; link: string }

const SITE = /(^|\.)(youtube\.com|youtu\.be|twitch\.tv)$/i
export const onVideoSite = (url: URL) => SITE.test(url.hostname)

// The address in a pasted text, or null when it isn't one (then a paste does nothing). Without
// http(s):// only YouTube and Twitch addresses count, so a word with a dot isn't taken for one.
export function linkIn(text: string) {
  const typed = text.trim()
  if (!typed || /\s/.test(typed)) return null
  const full = /^https?:\/\//i.test(typed)
  try {
    const url = new URL(full ? typed : `https://${typed}`)
    return full || SITE.test(url.hostname) ? url : null
  } catch {
    return null
  }
}

// Every address in a pasted text (Add videos, a paste of several links): one per line, or with
// spaces, commas, other words around them. Same rule as linkIn for each; the same one twice counts once.
export function linksIn(text: string) {
  const found = new Map<string, URL>()
  for (const word of text.split(/[\s,;<>"'()[\]]+/)) {
    const url = linkIn(word.replace(/[.!?:]+$/, ''))
    if (url && !found.has(url.href)) found.set(url.href, url)
  }
  return [...found.values()]
}

// Seconds from a link's time: t=90, t=90s, t=1m30s, t=1h2m3s (YouTube and Twitch), YouTube's
// start=90 and #t=90. 0 when there's none.
export function linkTime(url: URL) {
  const raw = url.searchParams.get('t') ?? url.searchParams.get('start') ?? new URLSearchParams(url.hash.slice(1)).get('t') ?? ''
  const parts = raw.trim().toLowerCase().match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/)
  return parts ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0) : 0
}

// The Add videos window: every link, put in folderId (null: To sort; DECISIONS.md "To watch, folders
// and suggestions", step 6). Added straight into a folder, a video teaches it nothing (clue null).
// A song stays in Music, whatever was picked. Skipped ones say why, short. One at a time, the last
// link first, so the list (newest added first) shows them in the order pasted.
export type SkippedLink = { link: string; reason: string }
const SKIP_REASONS: Record<string, () => string> = {
  'not-a-video': () => t('not a video'),
  'channel-link': () => t('a channel: use Add a follow'),
  'video-live': () => t('still live'),
  'video-upcoming': () => t('not started yet'),
  'video-not-found': () => t('not found (private or deleted?)'),
}
// stopped: true once its window is closed (Cancel), then no more links are read
export async function addVideos(links: URL[], folderId: string | null, progress: (done: number) => void, stopped = () => false) {
  const added: { followId: string; videoId: string }[] = []
  const skipped: SkippedLink[] = []
  const short = (url: URL) => url.href.replace(/^https?:\/\/(www\.)?/i, '')
  let done = 0
  for (const url of [...links].reverse()) {
    if (stopped()) break
    progress(done++)
    const skip = (reason: string) => skipped.unshift({ link: short(url), reason })
    if (!SITE.test(url.hostname)) {
      skip(t('only YouTube and Twitch'))
      continue
    }
    if (url.searchParams.get('list') && url.pathname.replace(/\/+$/, '') === '/playlist') {
      skip(t('a playlist: use Add a playlist'))
      continue
    }
    try {
      const { followId, video, already } = await addOrFindVideo(url.href)
      if (already) {
        const twice = already === 'towatch' && added.some((one) => one.videoId === video.id)
        skip(twice ? t('twice in the list') : already === 'playlist' ? t('already in a playlist') : already === 'watched' ? t('already in Watched') : t('already in To watch'))
        continue
      }
      // Like one added alone: started partway, so it joins the Queue
      keepLinkTime(video, linkTime(url))
      if (linkTime(url) > 0 && resumePosition(video.id)) queueStarted(video.id)
      if (!video.music) {
        // Seen before, it may still have a place (clearing a video keeps it): where it was put now,
        // To sort too, not its old folder
        const id = alertMarkId(video.id)
        const old = await db.videoPlaces.get(id)
        if (folderId) await db.videoPlaces.put({ ...old, id, folderId, clue: null, filed: undefined, updatedAt: Date.now() })
        else if (old?.folderId) await db.videoPlaces.put({ ...old, folderId: null, filed: undefined, updatedAt: Date.now() })
      }
      added.unshift({ followId, videoId: video.id })
    } catch (e) {
      const problem = SKIP_REASONS[(e as { code?: string }).code ?? '']
      skip(problem ? problem() : e instanceof Error ? e.message : String(e))
    }
  }
  progress(done)
  changed()
  return { added, skipped }
}

// Throws what to tell the user if it can't
export async function openPastedLink(url: URL): Promise<PastedLink> {
  if (!SITE.test(url.hostname)) throw new Error(t('Only YouTube and Twitch links can be opened here'))
  const list = url.searchParams.get('list')
  // A playlist's own page; a video playing in a playlist is the video
  if (list && url.pathname.replace(/\/+$/, '') === '/playlist') {
    const before = await db.videoPlaylists.get(alertMarkId(`playlist-${list}`)) // i18n-ok
    if (before && !before.deleted) return { kind: 'playlist', playlistId: before.id }
    return { kind: 'playlist', playlistId: (await addPlaylist(url.href, true))! } // null: only once stopped
  }
  try {
    const { followId, video, already, playlistId, channel, channelIcon, undo: outAgain } = await addOrFindVideo(url.href)
    const start = linkTime(url)
    if (loadPlayerSettings().copiedLink === 'play') {
      playVideo(video, playlistId, start)
      void markOpened(video.id)
      return { kind: 'video', followId, added: !already }
    }
    // Only if it showed there: not a watched one, nor one played from a note's link (in no list)
    const wasQueued = !!already && !video.watched && inQueue(video.id)
    // Copied again: wanted again, so back to To watch, a playlist's too (the Queue never shows watched ones)
    const watchedAgain = video.watched ? await setWatched(video.id, false) : undefined
    const positionBack = keepLinkTime(video, start)
    const queue = queueNow()
    queueFirst(video.id)
    // Everything as before the link: its place in the Queue (or out of it), where it continued, its ✓,
    // and out of To watch if the link put it there
    const undo = async () => {
      leaveQueue([video.id])
      backInQueue(queue, [video.id], [])
      positionBack?.()
      await watchedAgain?.()
      await outAgain?.()
    }
    return { kind: 'queued', video: { ...video, watched: false }, playlistId, channel, channelIcon, already: wasQueued, undo }
  } catch (e) {
    // i18n-ok: the Worker's answer, not shown
    if ((e as { code?: string }).code === 'channel-link') return { kind: 'channel', link: url.href }
    throw e
  }
}

// A link's time (?t=) becomes where it continues, unless it got further already. Gives back how to undo it
function keepLinkTime(video: PlayableVideo, start: number) {
  if (start <= 0 || (!video.live && start >= video.duration)) return
  if ((resumePosition(video.id)?.t ?? 0) >= start) return
  return savePosition(video.id, { t: Math.floor(start), length: Math.max(video.duration, start), ...(video.live && { live: true }) })
}

// ---------- What the Video tab shows ----------

// A line at the tab's bottom while a link is read or what went wrong, and what to do in the tab
// next (Add a follow filled in, show where a video or playlist went, or To watch's Queue). Kept here, so the
// shortcut can set them while the tab isn't open; the tab shows them when it is.
export type PasteLine = { busy: boolean; message: string; done?: boolean } | null // done: it worked (not an error)
export type PasteAction = { kind: 'follow'; link: string } | { kind: 'show'; id: string } | { kind: 'queue' }
let line: PasteLine = null
let action: PasteAction | null = null
let pasteAt = 0 // the latest paste: an older one finishing late changes nothing
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

export function subscribePaste(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const pasteLine = () => line
export const pasteAction = () => action
// The pop-up's "Added to queue" card was clicked: the window comes up on To watch's Queue
export function showQueueInTab() {
  action = { kind: 'queue' }
  notify()
  window.dispatchEvent(new CustomEvent('show-video-tab'))
}

// The pop-up's Undo: the link it's about, as if it was never sent
let queuedUndo: { at: number; undo: () => Promise<void> } | null = null
export async function undoQueued({ at, video }: QueuedNote) {
  if (queuedUndo?.at !== at) return leaveQueue([video.id]) // SyncR started again since: only out of the Queue
  const { undo } = queuedUndo
  queuedUndo = null
  await undo()
}

// The tab did it
export function pasteActionDone() {
  action = null
  notify()
}

// ---------- The shortcut (PC) ----------

// Ctrl+Alt+Shift+V (unless changed) anywhere in Windows: Rust reads the copied text (the page can't while SyncR is
// hidden) and sends it here. Only while the Video tab is on: its keys go back to the other apps after.
export function startLinkShortcut() {
  if (!isPcApp()) return
  let stop: (() => void) | null = null
  let stopped = false
  void listen<string>('link-shortcut', (event) => void pasteLink(linkIn(event.payload), true)).then((unlisten) => {
    if (stopped) unlisten()
    else stop = unlisten
  })
  const turn = (on: boolean) => invoke('link_shortcut', { on }).catch((error) => console.error('Link shortcut failed', error))
  void turn(true)
  return () => {
    void turn(false)
    stopped = true
    stop?.()
  }
}

function showLine(next: PasteLine, at: number) {
  line = next
  notify()
  if (next && !next.busy) setTimeout(() => at === pasteAt && line === next && ((line = null), notify()), 8000)
}

// Opens a link from a paste in the tab or from the shortcut. Only the shortcut brings the main
// window up, and only when there's something to see in it: a video just plays.
export async function pasteLink(url: URL | null, fromShortcut: boolean) {
  const at = ++pasteAt
  const bringUp = () => {
    if (fromShortcut) window.dispatchEvent(new CustomEvent('show-video-tab'))
  }
  if (!url) {
    showLine({ busy: false, message: t('The copied text isn’t a YouTube or Twitch link') }, at)
    bringUp()
    return
  }
  showLine({ busy: true, message: t('Opening the link…') }, at)
  try {
    const result = await openPastedLink(url)
    if (at !== pasteAt) return
    if (result.kind === 'channel') action = { kind: 'follow', link: result.link }
    else if (result.kind === 'playlist') action = { kind: 'show', id: result.playlistId }
    // From the shortcut, a video doesn't move the tab you may not be looking at: the pop-up says it
    else if (result.kind === 'queued' && fromShortcut) {
      const { video, playlistId, channel, channelIcon, already, undo } = result
      const sentAt = Date.now()
      queuedUndo = { at: sentAt, undo }
      saveQueuedNote({ video, playlistId, channel, channelIcon, already, at: sentAt })
    }
    else if (result.kind === 'queued') action = { kind: 'queue' }
    else if (result.added && !fromShortcut) action = { kind: 'show', id: result.followId }
    const queuedHere = result.kind === 'queued' && !fromShortcut
    showLine(queuedHere ? { busy: false, done: true, message: result.already ? t('Already in the Queue') : t('Added to queue') } : null, at)
    if (result.kind !== 'video' && result.kind !== 'queued') bringUp()
  } catch (e) {
    if (at !== pasteAt) return
    showLine({ busy: false, message: e instanceof Error ? e.message : String(e) }, at)
    bringUp()
  }
}
