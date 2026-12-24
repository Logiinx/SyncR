// Watched or cleared videos are removed after a while (Settings → Video), so the Video tab's data
// doesn't pile up forever (user, 2026-12-16): the video, its mark, its video added by link and its
// place, here and in Dropbox. What always stays: videos not watched yet, videos you put in one of your
// folders (not those a folder filed by itself, user, 2026-12-24), any in Rewatch or in a playlist, and a
// video its channel still lists (the next check would bring it back as new and unwatched).
import { useLiveQuery } from 'dexie-react-hooks'
import { alertMarkId, changed, db, type AddedVideo, type VideoMark, type VideoPlace, type VideoRow } from './db'
import { read, write } from './localState'
import { ADDED, inRewatch, liveFolders, MUSIC, withBuiltIn } from './videoFolders'

const DAY = 86_400_000

// A synced setting: every device must apply the same rule, or a mark removed on one would leave
// its video unwatched on another
const SETTING = 'video-keep-watched' // lower case: Dropbox lists file names in lower case
export const KEEP_WATCHED = [7, 30, 91, 365, null] // days; null = forever
const KEEP_DEFAULT = 30

export async function loadKeepWatched(): Promise<number | null> {
  const row = await db.settings.get(SETTING)
  return row ? (row.value as number | null) : KEEP_DEFAULT
}

export async function saveKeepWatched(days: number | null) {
  const change = { value: days, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, change))) await db.settings.put({ name: SETTING, ...change })
  write(TIDIED_KEY, 0) // applied at the next video check
  changed()
}

export const useKeepWatched = () => useLiveQuery(loadKeepWatched, [])

// The videos to remove now, by mark id. Counted from the mark's last change (watched, cleared, or
// opened again): the Watched list's order. A video added by link has the same id as its mark.
export function oldVideos(input: {
  marks: VideoMark[]
  rows: VideoRow[]
  places: VideoPlace[]
  folderIds: Set<string> // the folders a video stays in
  rewatchIds: Set<string> // those of them in Rewatch: also one filed by itself stays
  inPlaylist: Set<string> // mark ids
  listed: (row: VideoRow) => boolean // its channel's latest list has it (or isn't known yet)
  keepDays: number
  now: number
}) {
  const before = input.now - input.keepDays * DAY
  const listed = new Set(input.rows.filter(input.listed).map((row) => alertMarkId(row.id)))
  const inFolder = new Set(input.places.filter((place) => place.folderId && (place.filed ? input.rewatchIds : input.folderIds).has(place.folderId)).map((place) => place.id))
  return input.marks
    .filter((mark) => (mark.watched || mark.cleared) && mark.updatedAt < before)
    .filter((mark) => !input.inPlaylist.has(mark.id) && !inFolder.has(mark.id) && !listed.has(mark.id))
    .map((mark) => mark.id)
}

// The videos removed on this device, so a check that finds one listed again doesn't bring it back as
// new (saveVideos, video.ts). Only the latest: a channel lists its newest ones.
const REMOVED_KEY = 'syncr.videoRemoved'
const REMOVED_KEPT = 2000
export const removedBefore = () => new Set(read<string[]>(REMOVED_KEY, []))
function rememberRemoved(ids: string[]) {
  if (ids.length) write(REMOVED_KEY, [...new Set([...read<string[]>(REMOVED_KEY, []), ...ids])].slice(-REMOVED_KEPT))
}

// Once a day, after a video check. listed: see oldVideos.
const TIDIED_KEY = 'syncr.videoTidied'

export async function removeOldVideos(listed: (row: VideoRow) => boolean) {
  if (Date.now() - read<number>(TIDIED_KEY, 0) < DAY) return
  const keepDays = await loadKeepWatched()
  if (keepDays !== null) {
    const [marks, rows, added, places, folders, playlists, lists] = await Promise.all([
      db.videoMarks.toArray(),
      db.videos.toArray(),
      db.addedVideos.toArray(),
      db.videoPlaces.toArray(),
      db.videoFolders.toArray(),
      db.videoPlaylists.toArray(),
      db.playlistVideos.toArray(),
    ])
    // Added by you and Music's top only sort the list: a video there counts as in no folder
    const live = liveFolders(withBuiltIn(folders))
    const folderIds = new Set(live.map((folder) => folder.id).filter((id) => id !== ADDED && id !== MUSIC))
    const shownLists = new Set(playlists.filter((playlist) => !playlist.deleted).map((playlist) => playlist.id))
    const inPlaylist = new Set(lists.filter((list) => shownLists.has(list.id)).flatMap((list) => list.videos.map((video) => alertMarkId(video.id))))
    const old = new Set(oldVideos({ marks, rows, places, folderIds, rewatchIds: inRewatch(live), inPlaylist, listed, keepDays, now: Date.now() }))
    if (old.size) await removeVideos(old, marks, rows, added, places)
  }
  write(TIDIED_KEY, Date.now())
}

async function removeVideos(old: Set<string>, marks: VideoMark[], rows: VideoRow[], added: AddedVideo[], places: VideoPlace[]) {
  const seen = marks.filter((mark) => old.has(mark.id))
  const removed = await db.transaction('rw', [db.videoMarks, db.videos, db.addedVideos, db.videoPlaces], async () => {
    // Not one changed since it was read (opened or ticked again meanwhile)
    const now = await db.videoMarks.bulkGet(seen.map((mark) => mark.id))
    const ids = new Set(seen.filter((mark, i) => now[i]?.updatedAt === mark.updatedAt).map((mark) => mark.id))
    await db.videoMarks.bulkDelete([...ids])
    await db.videos.bulkDelete(rows.filter((row) => ids.has(alertMarkId(row.id))).map((row) => row.id))
    await db.addedVideos.bulkDelete(added.filter((video) => ids.has(video.id)).map((video) => video.id))
    await db.videoPlaces.bulkDelete(places.filter((place) => ids.has(place.id)).map((place) => place.id))
    return ids
  })
  rememberRemoved([...rows.filter((row) => removed.has(alertMarkId(row.id))).map((row) => row.id), ...added.filter((video) => removed.has(video.id)).map((video) => video.videoId)])
  const synced = <T extends { id: string; syncedRev?: string }>(list: T[]) => list.filter((item) => item.syncedRev && removed.has(item.id)).map((item) => item.id)
  addRemovedFiles({ videomarks: synced(marks), addedvideos: synced(added), videoplaces: synced(places) })
  changed()
}

// ---------- Their files in Dropbox (sync.ts) ----------
// Kept on this device until gone from Dropbox: a sync cut short tries again, instead of bringing a
// removed video back (an added video back without its Watched mark would show as not watched).
const FILES_KEY = 'syncr.videoRemovedFiles' // folder → file names

function addRemovedFiles(files: Record<string, string[]>) {
  const all = read<Record<string, string[]>>(FILES_KEY, {})
  for (const [folder, ids] of Object.entries(files)) {
    if (ids.length) all[folder] = [...new Set([...(all[folder] ?? []), ...ids])]
  }
  write(FILES_KEY, all)
}

// sync.ts's removeOld for these folders: the files still to delete. One already gone from Dropbox
// is done; one back on this device (added again by its link) is left alone.
export function removedFiles(folder: string, table: { get: (id: string) => Promise<unknown> }) {
  return async (inDropbox: ReadonlyMap<string, string>) => {
    const all = read<Record<string, string[]>>(FILES_KEY, {})
    const left: string[] = []
    for (const id of all[folder] ?? []) if (inDropbox.has(id) && !(await table.get(id))) left.push(id)
    // Read again: more can have been added during the wait (removeOldVideos)
    const now = read<Record<string, string[]>>(FILES_KEY, {})
    const added = (now[folder] ?? []).filter((id) => !all[folder]?.includes(id))
    if (left.length || added.length) now[folder] = [...left, ...added]
    else delete now[folder]
    write(FILES_KEY, now)
    return left
  }
}

// Another device removed an old video (its mark's file is gone): its video goes here too, or it
// would show again as not watched
export async function removeVideosOf(markIds: string[]) {
  const ids = new Set(markIds)
  const gone = (await db.videos.toArray()).filter((row) => ids.has(alertMarkId(row.id))).map((row) => row.id)
  await db.videos.bulkDelete(gone)
  rememberRemoved(gone)
}
