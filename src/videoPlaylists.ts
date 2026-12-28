import { alertMarkId, changed, db, type PlaylistEpisode, type VideoPlaylist } from './db'
import { FieldProblem } from './fieldProblem'
import { t } from './i18n'
import { igdbProxyFetch } from './igdb'
import { read, write } from './localState'
import { autoRewatchOn, REWATCH, shownFolderIds } from './videoFolders'
import type { CheckFailure, ListedVideo } from './video'
import { passingStatus } from './hiccups'

// The Video tab's YouTube playlists: read through the Worker, checked once a day if asked, played
// in their order. Checked as part of checkVideos (video.ts).

const DAY = 24 * 60 * 60 * 1000
// Like the follows' in video.ts, for the playlists: what went wrong, by playlist id
export const playlistFailures = new Map<string, CheckFailure>()
// A failing playlist waits longer each time (each read uses YouTube's quota), up to the day a
// working one waits. Check for new videos reads it at once.
const FIRST_RETRY = 15 * 60 * 1000
const PLAYLISTS_CHECKED_KEY = 'syncr.videoPlaylistsChecked' // playlist id → when its videos were last read

export const playlistAddress = (playlist: VideoPlaylist) => `https://www.youtube.com/playlist?list=${playlist.listId}`

// All of a playlist's pages, a request each. A problem has the Worker's answer as its code.
async function readPlaylist(link: string) {
  const videos: (ListedVideo & { channel: string; channelId: string })[] = []
  let info: { id: string; name: string } | null = null
  let pageToken: string | null = null
  do {
    const response: Response = await igdbProxyFetch('video/playlist', JSON.stringify({ link, pageToken }), 30_000)
    const answer = await response.json().catch(() => null)
    if (!response.ok || !Array.isArray(answer?.videos)) throw Object.assign(new Error(String(answer?.error ?? response.status)), { code: String(answer?.error ?? ''), status: response.status })
    info ??= { id: answer.id, name: answer.name }
    videos.push(...answer.videos)
    pageToken = answer.nextPageToken
  } while (pageToken)
  return { ...info!, videos }
}

// Saves what YouTube lists, in its order. A video can be in a playlist twice: only its first place.
// The first time they're what you asked for, not news.
async function saveEpisodes(id: string, listed: Awaited<ReturnType<typeof readPlaylist>>['videos'], first: boolean) {
  await db.transaction('rw', db.playlistVideos, async () => {
    const saved = (await db.playlistVideos.get(id))?.videos ?? []
    const videos = episodesOf(saved, listed, first)
    // Only when different: every save redraws the list
    if (first || JSON.stringify(videos) !== JSON.stringify(saved)) await db.playlistVideos.put({ id, videos })
  })
}

function episodesOf(saved: PlaylistEpisode[], listed: Awaited<ReturnType<typeof readPlaylist>>['videos'], first: boolean): PlaylistEpisode[] {
  const old = new Map(saved.map((video) => [video.id, video]))
  const seen = new Set<string>()
  return listed.flatMap((video) => {
    const rowId = `youtube-${video.id}`
    if (seen.has(rowId)) return []
    seen.add(rowId)
    const before = old.get(rowId)
    return [{
      id: rowId,
      platform: 'youtube' as const,
      channelId: video.channelId,
      channel: video.channel,
      kind: video.kind,
      title: video.title,
      url: video.url,
      thumbnail: video.thumbnail,
      published: Date.parse(video.published),
      duration: video.duration,
      ...(video.live && { live: true }),
      fresh: before ? before.fresh : !first,
      later: before ? before.later : !first,
      foundAt: before ? before.foundAt : first ? undefined : Date.now(),
    }]
  })
}

function playlistChecked(id: string) {
  write(PLAYLISTS_CHECKED_KEY, { ...read<Record<string, number>>(PLAYLISTS_CHECKED_KEY, {}), [id]: Date.now() })
}

// Once a day those that keep checking. Any playlist whose videos aren't here yet (it arrived by
// sync) gets them once. One with a video still live: at every check, for its length and its end. One removed from YouTube keeps the videos it had. Gives back what to say
// when offline.
export async function checkPlaylists(force: boolean) {
  const [all, lists] = await Promise.all([db.videoPlaylists.toArray(), db.playlistVideos.toArray()])
  const live = all.filter((playlist) => !playlist.deleted)
  const liveIds = new Set(live.map((playlist) => playlist.id))
  // Removed on another device
  const leftOver = lists.filter((list) => !liveIds.has(list.id)).map((list) => list.id)
  if (leftOver.length) await db.playlistVideos.bulkDelete(leftOver)
  const have = new Set(lists.map((list) => list.id))
  const withLive = new Set(lists.filter((list) => list.videos.some((video) => video.live)).map((list) => list.id))
  const checked = read<Record<string, number>>(PLAYLISTS_CHECKED_KEY, {})
  for (const playlist of live) {
    const first = !have.has(playlist.id)
    const due = first || withLive.has(playlist.id) || (playlist.keepChecking && (force || Date.now() - (checked[playlist.id] ?? 0) >= DAY))
    if (!due) continue
    const failure = playlistFailures.get(playlist.id)
    if (failure && !force && Date.now() < failure.retryAt) continue
    try {
      await saveEpisodes(playlist.id, (await readPlaylist(playlistAddress(playlist))).videos, first)
      playlistChecked(playlist.id)
      playlistFailures.delete(playlist.id)
    } catch (e) {
      if ((e as { offline?: boolean }).offline) {
        console.warn('Playlist check failed', e)
        return (e as Error).message
      }
      // i18n-ok: the Worker's answer, not shown
      if ((e as { code?: string }).code === 'playlist-not-found') {
        playlistChecked(playlist.id)
        playlistFailures.delete(playlist.id)
        continue
      }
      console.warn('Playlist check failed', e)
      const count = (failure?.count ?? 0) + 1
      playlistFailures.set(playlist.id, { count, retryAt: Date.now() + Math.min(FIRST_RETRY * 2 ** (count - 1), DAY), error: { name: playlist.name, reason: e instanceof Error ? e.message : String(e) }, passing: passingStatus(e) })
    }
  }
  return null
}

// Throws what to tell the user if it can't, or if it's there already. stopped: true once its window is
// closed (Cancel): then nothing is added, and it gives back null.
export async function addPlaylist(link: string, keepChecking: boolean, stopped = () => false) {
  let found
  try {
    found = await readPlaylist(link.trim())
  } catch (e) {
    const code = (e as { code?: string }).code
    if ((e as { offline?: boolean }).offline) throw e
    // i18n-ok: the Worker's answer, not shown
    if (code === 'not-a-playlist') throw new FieldProblem(t('This isn’t a playlist’s link. Paste the address of a YouTube playlist.'))
    // i18n-ok: the Worker's answer, not shown
    if (code === 'playlist-not-found') throw new FieldProblem(t('No playlist found at this link. It may be private.'))
    // i18n-ok: the Worker's answer, not shown
    if (code?.startsWith('Unknown endpoint')) throw new Error(t('Your Worker needs its latest version for playlists.'))
    throw e
  }
  if (stopped()) return null
  const id = alertMarkId(`playlist-${found.id}`) // i18n-ok
  const before = await db.videoPlaylists.get(id)
  if (before && !before.deleted) throw new FieldProblem(t('This playlist is already in the list'))
  const now = Date.now()
  // Back in its folder if it still exists; finished and at the top: in Rewatch if that's on
  const toRewatch = !keepChecking && autoRewatchOn() && !(await shownFolderIds()).has(before?.folderId ?? '')
  // Both in one go: a check running now would take its videos for those of a removed playlist
  await db.transaction('rw', db.playlistVideos, db.videoPlaylists, async () => {
    await saveEpisodes(id, found.videos, true)
    await db.videoPlaylists.put({
      ...before,
      ...(toRewatch && { folderId: REWATCH }),
      id,
      listId: found.id,
      name: found.name,
      keepChecking,
      newestFirst: false,
      youtubeOrder: false,
      deleted: false,
      ...(before && { restoredAt: now }),
      updatedAt: now,
    })
  })
  playlistChecked(id)
  changed()
  return id
}

export async function changePlaylist(id: string, change: Partial<Pick<VideoPlaylist, 'keepChecking' | 'newestFirst' | 'youtubeOrder' | 'folderId'>>) {
  // Its check turned off at the top: finished, in Rewatch if that's on
  if (change.keepChecking === false && autoRewatchOn() && !(await shownFolderIds()).has((await db.videoPlaylists.get(id))?.folderId ?? '')) {
    change = { ...change, folderId: REWATCH }
  }
  await db.videoPlaylists.update(id, { ...change, updatedAt: Date.now() })
  changed()
}

// The marks stay, like when a follow is removed. Its videos show in the main list again if their
// channel is followed.
export async function removePlaylist(id: string) {
  await db.videoPlaylists.update(id, { deleted: true, updatedAt: Date.now() })
  await db.playlistVideos.delete(id)
  changed()
}

// Oldest first by upload date (same date: YouTube's order), or YouTube's order if chosen; then
// turned around for newest first. A video without a date counts as the newest.
export function playOrder<T extends { published: number }>(videos: T[], playlist: VideoPlaylist) {
  const when = (video: T) => (Number.isFinite(video.published) ? video.published : Infinity)
  const ordered = playlist.youtubeOrder ? [...videos] : [...videos].sort((a, b) => when(a) - when(b) || 0)
  return playlist.newestFirst ? ordered.reverse() : ordered
}

// The video to play after this one: the next not watched yet, in the order chosen now
export async function nextInPlaylist(playlistId: string, videoId: string) {
  const [playlist, list] = await Promise.all([db.videoPlaylists.get(playlistId), db.playlistVideos.get(playlistId)])
  if (!playlist || playlist.deleted || !list) return null
  const videos = playOrder(list.videos, playlist)
  const at = videos.findIndex((video) => video.id === videoId)
  if (at < 0) return null
  const after = videos.slice(at + 1)
  const marks = await db.videoMarks.bulkGet(after.map((video) => alertMarkId(video.id)))
  const next = after.find((_, i) => !marks[i]?.watched)
  return next ? { ...next, watched: false } : null
}
