import { useSyncExternalStore } from 'react'
import { alertMarkId, changed, db, type VideoClue, type VideoFolder, type VideoPlace } from './db'
import { read, write } from './localState'
import { filesOnlyIn, type RuleChange } from './videoRules'

// The Video tab's folders. A video's place is kept by its mark's id (see video.ts).
export async function createFolder(name: string, parentId: string | null, look: FolderLook = {}, learning: FolderLearning = {}) {
  const id = crypto.randomUUID()
  // What's left empty isn't written (update() removes it, put() would keep it as a blank)
  const set = Object.fromEntries(Object.entries({ ...look, ...learning }).filter(([, value]) => value !== undefined))
  await db.videoFolders.put({ id, name, parentId, channel: null, ...set, deleted: false, updatedAt: Date.now() })
  changed()
  return id
}

// A folder's look (folderIcons.tsx): its icon, color and tinted circle. Missing: the folder icon, grey,
// plain (new ones start so, user 2026-12-09)
export type FolderLook = Partial<Pick<VideoFolder, 'icon' | 'color' | 'tinted'>>
export const CHANNEL_ICON = 'tv' // i18n-ok

// Folders inside a channel (from before folders were your own) become your own (user, 2026-12-09):
// those at the channel's top go into a new folder named after it (📺), so they stay grouped and
// nothing is lost; their sub-folders follow. The new folder's id comes from the channel, so two
// devices doing it make the same one. Deleted ones are left alone. The rows to save (none: done).
export function convertedChannelFolders(folders: VideoFolder[], nameOf: (key: string) => string, now = Date.now()): VideoFolder[] {
  const old = folders.filter((folder) => folder.channel && !folder.deleted)
  const parents = new Map<string, VideoFolder>()
  for (const folder of old) {
    const key = folder.channel!
    if (folder.parentId || parents.has(key)) continue
    const id = `channel-${alertMarkId(key)}` // i18n-ok
    parents.set(key, { id, name: nameOf(key), icon: CHANNEL_ICON, parentId: null, channel: null, deleted: false, updatedAt: now })
  }
  const moved = old.map((folder) => ({ ...folder, parentId: folder.parentId ?? parents.get(folder.channel!)!.id, channel: null, updatedAt: now }))
  return [...parents.values(), ...moved]
}

// Run when the Video tab opens. A channel's name: its follow's (even an old one), else one of its
// videos'; its id if none is known. (Same key as channelKey in video.ts, which imports this file.)
export async function convertChannelFolders() {
  const folders = await db.videoFolders.toArray()
  if (!folders.some((folder) => folder.channel && !folder.deleted)) return
  const [follows, added, lists] = await Promise.all([db.videoFollows.toArray(), db.addedVideos.toArray(), db.playlistVideos.toArray()])
  const key = (of: { platform: string; channelId: string }) => `${of.platform} ${of.channelId}` // i18n-ok
  const names = new Map<string, string>()
  for (const video of [...lists.flatMap((list) => list.videos), ...added]) if (video.channel) names.set(key(video), video.channel)
  // Live follows last, so their name wins
  for (const follow of [...follows].sort((a, b) => Number(b.deleted) - Number(a.deleted))) names.set(key(follow), follow.name)
  const rows = convertedChannelFolders(folders, (channel) => names.get(channel) ?? channel.split(' ').slice(1).join(' '))
  if (!rows.length) return
  await db.videoFolders.bulkPut(rows)
  changed()
}

// A video as the list shows it (FeedVideo in video.ts): title is DeArrow's when originalTitle is set
interface ShownVideo {
  id: string
  platform: string
  channelId: string
  channel: string
  title: string
  originalTitle?: string
}

// What a video teaches the folder it's sorted into (videoSuggest.ts)
export function clueOf(video: ShownVideo): VideoClue {
  const clue: VideoClue = { channel: `${video.platform} ${video.channelId}`, channelName: video.channel, title: video.originalTitle ?? video.title } // i18n-ok
  if (video.originalTitle) clue.betterTitle = video.title
  return clue
}

// Moved by hand (menu, folder button, drag, the picked videos' bar): it teaches its new folder.
// null = back to the main list (its clue stays, but teaches nothing there). Gives the place it had
// (Undo: putPlacesBack).
export async function moveToFolder(video: ShownVideo, folderId: string | null) {
  const id = alertMarkId(video.id)
  const place = await db.transaction('rw', db.videoPlaces, async () => {
    const before = await db.videoPlaces.get(id)
    await db.videoPlaces.put({ ...before, id, folderId, clue: clueOf(video), filed: undefined, updatedAt: Date.now() })
    return before
  })
  changed()
  return place
}

// Undo of moves: each video back in its folder, with the clue it had (what it taught goes too).
// A change like any move (synced), on top of what's saved now (its Dropbox revision stays).
export async function putPlacesBack(before: { videoId: string; place: VideoPlace | undefined }[]) {
  await db.transaction('rw', db.videoPlaces, async () => {
    for (const { videoId, place } of before) {
      const id = alertMarkId(videoId)
      const now = await db.videoPlaces.get(id)
      await db.videoPlaces.put({ ...now, id, folderId: place?.folderId ?? null, clue: place?.clue, filed: place?.filed, updatedAt: Date.now() })
    }
  })
  changed()
}

// Videos sorted before suggestions teach too (user, 2026-12-09): their clue is filled from what this
// device knows of them. Run when the Video tab's list is loaded; those it doesn't know wait for later.
// Not a change worth syncing on its own: updatedAt stays, so it isn't sent and another device's
// move still wins (that device fills its own).
export async function fillOldClues(videos: ShownVideo[]) {
  const byId = new Map(videos.map((video) => [alertMarkId(video.id), video]))
  // In one go, so a move made meanwhile isn't overwritten
  await db.transaction('rw', db.videoPlaces, async () => {
    const places = await db.videoPlaces.filter((place) => !!place.folderId && place.clue === undefined).toArray()
    const filled = places.flatMap((place) => {
      const video = byId.get(place.id)
      return video ? [{ ...place, clue: clueOf(video) }] : []
    })
    if (filled.length) await db.videoPlaces.bulkPut(filled)
  })
}

// Rewatch: a built-in folder, its own list or a section at the bottom of To watch, for what you
// watch again (finished playlists...). Its videos stay there once watched, grayed. Never saved:
// what's in it has this id as its folder (an older app version shows those as in no folder).
export const REWATCH = 'rewatch' // i18n-ok
export const rewatchFolder = (): VideoFolder => ({ id: REWATCH, name: '', parentId: null, channel: null, deleted: false, updatedAt: 0 })

// Music: the same for the Music list, which holds the videos of follows marked as music (by their
// channel, not by a move) and folders of their own. Never saved either.
export const MUSIC = 'music' // i18n-ok
export const musicFolder = (): VideoFolder => ({ id: MUSIC, name: '', parentId: null, channel: null, deleted: false, updatedAt: 0 })

// Added by you: was To watch's section for videos added by their link, which could also hold your
// folders and playlists (user, 2026-11-30; the section went 2026-12-08, what's in it shows with your
// other folders and playlists, so no data changed). Never saved either; what's in it has this id as
// its parent or folder (an older app version hides such a folder, its videos then show loose).
export const ADDED = 'added' // i18n-ok
export const addedFolder = (): VideoFolder => ({ id: ADDED, name: '', parentId: null, channel: null, deleted: false, updatedAt: 0 })
export const builtIn = (id: string) => id === REWATCH || id === MUSIC || id === ADDED

// A setting of this PC (Settings → Video) that the Video tab follows live
export function localSwitch(key: string, start = false) {
  return localSetting(key, start)
}

function localSetting<T>(key: string, start: T) {
  let on = read(key, start)
  const listeners = new Set<() => void>()
  return {
    get: () => on,
    set(value: T) {
      on = value
      write(key, value)
      for (const listener of listeners) listener()
    },
    use: () => useSyncExternalStore((listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }, () => on),
  }
}

// Where To watch's column of names shows (user, 2026-12-08): on the left (the default) or the right,
// at the window's edge
const columnRight = localSwitch('syncr.video.columnRight')
export const setColumnRight = columnRight.set
export const useColumnRight = columnRight.use

// Where the Queue shows in To watch (user, 2026-12-08): a small list on the right (the default) or the
// left, next to the list and in view while it scrolls, or fixed on top of the list (also in a window
// too narrow for a column). Was an on/off "In the list", which the top replaces.
export type QueuePlace = 'right' | 'left' | 'top' // i18n-ok
const queuePlace = localSetting<QueuePlace>('syncr.video.queuePlace', read('syncr.video.queueInList', false) ? 'top' : 'right')
export const setQueuePlace = queuePlace.set
export const useQueuePlace = queuePlace.use

// A folder button on a video while the mouse is over it, opening Move to folder (user, 2026-12-08;
// on by default). Off: right-click only.
const folderButton = localSwitch('syncr.video.folderButton', true)
export const setFolderButton = folderButton.set
export const useFolderButton = folderButton.use

// Finished playlists (no daily check) go to Rewatch by themselves: when added, when their check is
// turned off, and all at once when this is turned on. Only from the top: one in your own folder
// stays there. Turning it off leaves them where they are; one taken out by hand stays out (until
// this is turned on again).
const autoRewatch = localSwitch('syncr.video.autoRewatch')
export const autoRewatchOn = autoRewatch.get
export const useAutoRewatch = autoRewatch.use
export async function setAutoRewatch(on: boolean) {
  autoRewatch.set(on)
  if (!on) return
  const shown = await shownFolderIds()
  const moving = (await db.videoPlaylists.toArray()).filter((playlist) => !playlist.deleted && !playlist.keepChecking && !shown.has(playlist.folderId ?? ''))
  if (!moving.length) return
  await db.videoPlaylists.bulkPut(moving.map((playlist) => ({ ...playlist, folderId: REWATCH, updatedAt: Date.now() })))
  changed()
}

// The folders a playlist can be in (a deleted one's: at the top)
export async function shownFolderIds() {
  return new Set(liveFolders(withBuiltIn(await db.videoFolders.toArray())).map((folder) => folder.id))
}
export const withBuiltIn = (folders: VideoFolder[]) => [rewatchFolder(), musicFolder(), addedFolder(), ...folders]

// Your own folder in or out of Rewatch (null = the top)
export async function moveFolder(id: string, parentId: string | null) {
  await db.videoFolders.update(id, { parentId, updatedAt: Date.now() })
  changed()
}

// The folders in Rewatch (or another built-in one: Music), at any depth, itself included
export function inRewatch(folders: VideoFolder[], root = REWATCH) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const ids = new Set<string>()
  for (const folder of folders) {
    let at: VideoFolder | undefined = folder
    while (at?.parentId) at = byId.get(at.parentId)
    if (at?.id === root) ids.add(folder.id)
  }
  return ids
}
export const inMusic = (folders: VideoFolder[]) => inRewatch(folders, MUSIC)

// The folders suggestions use (videoSuggest.ts): your own that show, not Rewatch's or Music's
// (user, 2026-12-09: those hold what's watched and songs)
export function suggestionFolders(all: VideoFolder[]) {
  const folders = liveFolders(withBuiltIn(all))
  const away = new Set([...inRewatch(folders), ...inMusic(folders)])
  return folders.filter((folder) => !builtIn(folder.id) && !away.has(folder.id))
}

// What a folder's Edit window sets for suggestions (videoSuggest.ts); its rules are on their own page
// (changeRules). undefined removes it (Dexie).
export type FolderLearning = Partial<Pick<VideoFolder, 'suggests' | 'files'>>

// The rules' page (VideoRulesPage.tsx): a change worked out from the folder as saved now, so two quick ones
// don't undo each other. filesHere: the channel it sets to "Files here", then no longer set so elsewhere.
export async function changeRules(id: string, change: (folder: VideoFolder) => FolderLearning & RuleChange & Pick<VideoFolder, 'frozen'>, filesHere?: string) {
  await db.transaction('rw', db.videoFolders, async () => {
    const folders = await db.videoFolders.toArray()
    const folder = folders.find((one) => one.id === id)
    if (!folder) return
    const updatedAt = Date.now()
    await db.videoFolders.update(id, { ...change(folder), updatedAt })
    if (!filesHere) return
    for (const other of filesOnlyIn(folders, id, filesHere)) await db.videoFolders.update(other.id, { ...other.change, updatedAt })
  })
  changed()
}

// The folder's Edit window
// undefined removes (Dexie): grey, not tinted, and the old emoji once it has an icon
export async function editFolder(id: string, name: string, look: FolderLook, learning: FolderLearning = {}) {
  await db.videoFolders.update(id, { name, icon: look.icon, color: look.color, tinted: look.tinted, emoji: undefined, ...learning, updatedAt: Date.now() })
  changed()
}

// Folders inside folders: 3 levels at most (user, 2026-12-08). A folder's level: 1 at the top (built-in
// ones like Rewatch don't count). Those made before the limit may go deeper; they stay.
export const MAX_LEVELS = 3
export function folderLevel(folders: VideoFolder[], id: string) {
  let level = 0
  for (let folder = folders.find((one) => one.id === id); folder && !builtIn(folder.id); folder = folders.find((one) => one.id === folder!.parentId)) level++
  return level
}

// With its sub-folders. Their videos show in the main list from then on: see liveFolders.
export async function deleteFolder(id: string) {
  const folders = await db.videoFolders.toArray()
  const gone = new Set([id])
  // A set, so even folders in a loop (see liveFolders) end
  for (let more = true; more; ) {
    more = false
    for (const folder of folders) {
      if (folder.parentId && gone.has(folder.parentId) && !gone.has(folder.id)) {
        gone.add(folder.id)
        more = true
      }
    }
  }
  await db.videoFolders.bulkPut(folders.filter((folder) => gone.has(folder.id)).map((folder) => ({ ...folder, deleted: true, updatedAt: Date.now() })))
  changed()
}

// The folders that show, by name. One whose parent was deleted (a sub-folder made on another device
// at the same time) doesn't: it would be out of reach, with its videos in it. Folders in a loop (two
// devices each dragging one into the other at the same time) show at the top, so nothing walking up
// the parents goes round forever.
export function liveFolders(all: VideoFolder[]) {
  const parents = new Map(all.map((folder) => [folder.id, folder.parentId]))
  const inLoop = (folder: VideoFolder) => {
    let at = folder.parentId
    for (let steps = 0; at && steps < all.length; steps++) {
      if (at === folder.id) return true
      at = parents.get(at) ?? null
    }
    return false
  }
  const folders = all.map((folder) => (inLoop(folder) ? { ...folder, parentId: null } : folder))
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const alive = (folder: VideoFolder): boolean => {
    if (folder.deleted) return false
    if (!folder.parentId) return true
    const parent = byId.get(folder.parentId)
    return !!parent && alive(parent)
  }
  return folders.filter(alive).sort((a, b) => a.name.localeCompare(b.name))
}
