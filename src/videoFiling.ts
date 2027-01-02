import { alertMarkId, changed, db, type VideoFollow, type VideoPlace, type VideoRow } from './db'
import { clueOf, type ShownVideo, suggestionFolders } from './videoFolders'
import { betterTitles } from './videoTitles'
import { fileInto, learn, putBackOf, type SuggestModel, type Suggestion, teachersOf } from './videoSuggest'

// Folders that file by themselves (user, 2026-12-24): when a check finds new videos, those that clearly
// belong in a folder with its switch on go in, without passing through To sort. Which folder: fileInto
// (videoSuggest.ts). rows: a follow's new videos its rules keep, saved or about to be. Never a song, one
// added by its link, one in a playlist, one already watched or removed, or one that already has a place
// (moved or put back by hand).
// before: for those already in To sort whose title just changed (user, 2027-01-02), the titles they had.
// Only what the new title brings moves them: what was there when a rule was added stays (user, 2026-12-30).
export async function fileNewVideos(follow: VideoFollow, rows: VideoRow[], before?: Map<string, Titles>) {
  // Failing, they stay in To sort: the channel itself was read
  if (rows.length && !follow.music) await fileRows(follow, rows, before).catch((e) => console.warn('Filing new videos failed', e))
}

// The site's title, and DeArrow's when it has one
export interface Titles {
  title: string
  better?: string
}

async function fileRows(follow: VideoFollow, rows: VideoRow[], before?: Map<string, Titles>) {
  const folders = suggestionFolders(await db.videoFolders.toArray())
  if (!folders.some((folder) => folder.files && folder.suggests !== false)) return
  const ids = rows.map((row) => alertMarkId(row.id))
  const [places, marks, added, playlists, lists, better] = await Promise.all([
    db.videoPlaces.toArray(),
    db.videoMarks.bulkGet(ids),
    db.addedVideos.bulkGet(ids),
    db.videoPlaylists.filter((playlist) => !playlist.deleted).toArray(),
    db.playlistVideos.toArray(),
    betterTitles(rows.map((row) => row.id)),
  ])
  const shownLists = new Set(playlists.map((playlist) => playlist.id))
  const inPlaylist = new Set(lists.filter((list) => shownLists.has(list.id)).flatMap((list) => list.videos.map((video) => video.id)))
  const model = learn(folders, teachersOf(places), putBackOf(places))
  const filed = rows.flatMap((row, i): VideoPlace[] => {
    const intoWith = ({ title, better }: Titles) => fileInto(model, clueOf({ ...row, channel: follow.name, title: better ?? title, originalTitle: better && title }))
    if (added[i] || marks[i]?.watched || marks[i]?.cleared || inPlaylist.has(row.id)) return []
    const into = intoWith({ title: row.title, better: better.get(row.id) })
    if (!into) return []
    const old = before?.get(row.id)
    if (old && intoWith(old)?.folderId === into.folderId) return []
    return [{
      id: ids[i],
      folderId: into.folderId,
      clue: null, // teaches nothing: it would confirm its own guesses
      filed: whyFiled(into),
      // Not now but when it came out: a move by hand on another device, not received here yet, is
      // always newer, so it wins (localWins, sync.ts)
      updatedAt: row.published,
    }]
  })
  if (!filed.length) return
  // In one go, so a move made meanwhile isn't overwritten
  const saved = await db.transaction('rw', db.videoPlaces, async () => {
    const old = await db.videoPlaces.bulkGet(filed.map((place) => place.id))
    const free = filed.filter((_, i) => !old[i])
    await db.videoPlaces.bulkPut(free)
    return free.length
  })
  if (saved) changed()
}

const whyFiled = ({ sameChannel, yourWords, learnedWords }: Suggestion) => ({ sameChannel, words: [...yourWords, ...learnedWords] })

// ---------- What was in To sort before ----------

// "3 videos in To sort fit here" (user, 2026-12-30; "What goes here…", VideoFolderSorting.tsx): those
// the folder would take if they were new. Unlike new ones, also those added by their link or put back
// in To sort by hand: only a click moves them.
export interface Fitting {
  videoId: string
  filed: NonNullable<VideoPlace['filed']>
}
export function fittingIn(model: SuggestModel, folderId: string, toSort: ShownVideo[]): Fitting[] {
  return toSort.flatMap((video) => {
    const into = fileInto(model, clueOf(video))
    return into?.folderId === folderId ? [{ videoId: video.id, filed: whyFiled(into) }] : []
  })
}

// Moves them, as if the folder had filed them when they came (✦, teaches nothing). Gives the places
// they had (Undo: putPlacesBack).
export async function fileWaiting(folderId: string, videos: Fitting[]) {
  const ids = videos.map((video) => alertMarkId(video.videoId))
  const before = await db.transaction('rw', db.videoPlaces, async () => {
    const old = await db.videoPlaces.bulkGet(ids)
    // Now: a click, so it wins over an older move
    await db.videoPlaces.bulkPut(videos.map(({ filed }, i) => ({ ...old[i], id: ids[i], folderId, clue: null, filed, updatedAt: Date.now() })))
    return videos.map(({ videoId }, i) => ({ videoId, place: old[i] }))
  })
  changed()
  return before
}
