import { alertMarkId, changed, db, type VideoFollow, type VideoPlace, type VideoRow } from './db'
import { clueOf, type ShownVideo, suggestionFolders } from './videoFolders'
import { fileInto, learn, putBackOf, type SuggestModel, type Suggestion, teachersOf } from './videoSuggest'

// Folders that file by themselves (user, 2026-12-24): when a check finds new videos, those that clearly
// belong in a folder with its switch on go in, without passing through To sort. Which folder: fileInto
// (videoSuggest.ts). rows: a follow's new videos its rules keep, saved or about to be. Never a song, one
// added by its link, one in a playlist, one already watched or removed, or one that already has a place
// (moved or put back by hand).
export async function fileNewVideos(follow: VideoFollow, rows: VideoRow[]) {
  // Failing, they stay in To sort: the channel itself was read
  if (rows.length && !follow.music) await fileRows(follow, rows).catch((e) => console.warn('Filing new videos failed', e))
}

async function fileRows(follow: VideoFollow, rows: VideoRow[]) {
  const folders = suggestionFolders(await db.videoFolders.toArray())
  if (!folders.some((folder) => folder.files && folder.suggests !== false)) return
  const ids = rows.map((row) => alertMarkId(row.id))
  const [places, marks, added, playlists, lists] = await Promise.all([
    db.videoPlaces.toArray(),
    db.videoMarks.bulkGet(ids),
    db.addedVideos.bulkGet(ids),
    db.videoPlaylists.filter((playlist) => !playlist.deleted).toArray(),
    db.playlistVideos.toArray(),
  ])
  const shownLists = new Set(playlists.map((playlist) => playlist.id))
  const inPlaylist = new Set(lists.filter((list) => shownLists.has(list.id)).flatMap((list) => list.videos.map((video) => video.id)))
  const model = learn(folders, teachersOf(places), putBackOf(places))
  const filed = rows.flatMap((row, i): VideoPlace[] => {
    if (added[i] || marks[i]?.watched || marks[i]?.cleared || inPlaylist.has(row.id)) return []
    const into = fileInto(model, clueOf({ ...row, channel: follow.name }))
    if (!into) return []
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
