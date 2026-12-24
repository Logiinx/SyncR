import { alertMarkId, changed, db, type VideoFollow, type VideoPlace, type VideoRow } from './db'
import { clueOf, suggestionFolders } from './videoFolders'
import { fileInto, learn, putBackOf, teachersOf } from './videoSuggest'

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
      filed: { sameChannel: into.sameChannel, words: [...into.yourWords, ...into.learnedWords] },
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
