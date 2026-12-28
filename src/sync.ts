import type { Table, UpdateSpec } from 'dexie'
import { t } from './i18n'
import { animationsOn } from './animations'
import {
  db,
  imageIds,
  noteTitle,
  removeOldAlertMarks,
  removeOldDeletedCards,
  removeOldDeletedGames, removeOldDeletedFollows, removeOldDeletedFolders, removeOldDeletedPlaylists,
  savePendingEdits,
  type Note,
} from './db'
import { decrypt, encrypt, getKey } from './crypto'
import { clockTime, yearDate } from './dates'
import { deviceName } from './device'
import { noteDeviceSync } from './devices'
import { read, write } from './localState'
import { hasVideo } from './platform'
import { syncHistory } from './historySync'
import { removedFiles, removeVideosOf } from './videoTidy'
import { blobFromBytes } from './sealing'
import { markGlow, startGlows, unmarkGlow } from './syncGlow'
import {
  changesSince, deleteFile, download, isCursorReset, listFiles, ownWrites, upload, uploadMany,
  type Change, type FileInfo, type Upload,
} from './dropbox'

// Two-way sync between this device and Dropbox. Everything in Dropbox is encrypted.
//   /notes/<id>        one file per note
//   /deleted/<id>      marker left when a note is deleted, so other devices delete it too
//   /attachments/<id>  one file per image (never changes, so no conflicts)
//   /settings/<name>   app-wide settings that follow you, e.g. the color rules (lower-case names)
//   /cards/<id>        one file per Board card (a deleted one stays as a row with deleted = true)
//   /games/<id>        one file per game in the Games tab (same as cards)
//   /alerts/<id>       one file per calendar alert marked Done or snoozed (eventAlerts.ts)
//   /videofollows/<id> one file per channel followed in the Video tab (same as cards)
//   /videomarks/<id>   one file per video opened or watched (removed a while after watched: videoTidy.ts)
//   /addedvideos/<id>  one file per video added by its link (same)
//   /videofolders/<id> one file per folder in the Video tab (same as cards)
//   /videoplaylists/<id> one file per playlist in the Video tab (same as cards; its videos stay local)
//   /videoplaces/<id>  one file per video moved to a folder (same, unless in a folder)
//   /history/<note id>/<details>  older versions of notes (noteHistory.ts, historySync.ts)
//   /devices/<id>      when each device last synced (devices.ts), for Settings → Sync
// (/reminders/ held SyncR's own reminders, replaced by Google Calendar events in v0.16; syncs up to
// v0.38 removed it.)
// Rules (see DECISIONS.md, "Sync plan"):
// - A note changed on one side only: that version is copied to the other side.
// - Changed on both sides: the newest keeps the note, the other becomes a conflict copy.
// - Deleted on one side but edited on the other: the edit wins, the note comes back.
// - Settings, cards and games changed on both sides: the newest wins (no conflict copy),
//   except that a deletion beats an edit of a copy that hadn't seen it (see localWins).

// What's stored in /notes/<id> (before encryption)
interface RemoteNote {
  id: string
  title: string | null
  content: Note['content']
  text: string
  createdAt: number
  updatedAt: number
  device: string // which device saved this version, for conflict copy titles
}

export interface SyncResult {
  uploaded: number
  downloaded: number
  deleted: number
  conflicts: number
  unreadable: number // files in Dropbox that couldn't be decrypted or read: skipped (see readFile)
  cursor: string // Dropbox's "bookmark" for this sync, to wait for later changes
}

// Something changed in Dropbox during the sync. Trying again a bit later fixes it.
export class RetrySoonError extends Error {}


// The tables synced as one file per record (syncRecords below), in the order they sync.
// A new synced table only needs a line here (and its folder in the list at the top).
interface RecordFolder {
  folder: string
  sync: (remoteRevs: Map<string, string>, key: CryptoKey, result: SyncResult) => Promise<void>
}

function records<T extends SyncedRecord, TInsert>(
  folder: string,
  table: Table<T, string, TInsert>,
  options: {
    idOf?: (record: T) => string // its file name (default: its id)
    removeWhenGone?: boolean // see syncRecords
    removeOld?: (inDropbox: ReadonlyMap<string, string>) => Promise<string[]> // removes old deleted ones here, returns their ids
    whenGone?: (ids: string[]) => Promise<void> // after removing those another device removed
    glows?: boolean // new and deleted ones are tinted on screen (syncGlow.ts)
  } = {},
): RecordFolder {
  return {
    folder,
    async sync(remoteRevs, key, result) {
      // Old deleted ones disappear here (removeOld) and from Dropbox
      for (const id of (await options.removeOld?.(remoteRevs)) ?? []) {
        if (remoteRevs.delete(id)) await deleteFile(`/${folder}/${id}`)
      }
      const idOf = options.idOf ?? (byId as unknown as (record: T) => string) // records without idOf have an id
      const gone = await syncRecords(table, folder, remoteRevs, key, result, idOf, options.removeWhenGone, options.glows)
      if (gone.length) await options.whenGone?.(gone)
    },
  }
}

// A function, so the tables are read when sync runs (db is fully set up by then)
const recordFolders = (): RecordFolder[] => [
  // Settings (color rules, …): a setting missing in Dropbox is never removed here (settings aren't
  // deleted): it's kept, and sent again once it changes.
  records('settings', db.settings, { idOf: (setting) => setting.name, removeWhenGone: false }),
  // Board cards and games: changed on both sides means the newest wins. See syncRecords().
  records('cards', db.cards, { removeOld: removeOldDeletedCards, glows: true }),
  records('games', db.games, { removeOld: removeOldDeletedGames }),
  // Calendar alerts marked Done or snoozed: no deleted rows, an old mark goes here and from
  // Dropbox, and other devices remove theirs when they see its file is gone.
  records('alerts', db.alertMarks, { removeOld: removeOldAlertMarks }),
  // Video tab: followed channels, marks, videos added by link (a follow's videos stay local).
  // Only where the tab exists: a phone would download a file per video opened on the PC, for
  // nothing (it made catching up slow). Its folder list changes, so its next sync lists all once.
  ...(hasVideo()
    ? [
        records('videofollows', db.videoFollows, { removeOld: removeOldDeletedFollows }),
        // Old watched videos (videoTidy.ts): their files go, and a mark another device removed
        // takes its video here with it
        records('videomarks', db.videoMarks, { removeOld: removedFiles('videomarks', db.videoMarks), whenGone: removeVideosOf }),
        records('addedvideos', db.addedVideos, { removeOld: removedFiles('addedvideos', db.addedVideos) }),
        records('videofolders', db.videoFolders, { removeOld: removeOldDeletedFolders }),
        records('videoplaces', db.videoPlaces, { removeOld: removedFiles('videoplaces', db.videoPlaces) }),
        records('videoplaylists', db.videoPlaylists, { removeOld: removeOldDeletedPlaylists }),
      ]
    : []),
]

// The folders sync reads each time (not history/: see noteHistory.ts, nor devices/: devices.ts)
const NOTE_FOLDERS = ['/notes', '/deleted', '/attachments']

// ---------- What's in Dropbox ----------
// This device keeps the file list of the synced folders, with Dropbox's bookmark (cursor) for
// that moment (db.remoteFiles, db.syncListing). A sync then only asks what changed since,
// usually one request instead of one listing per folder. The whole list is fetched again the
// first time, once a day (in case the saved one ever drifted), when Dropbox forgot the
// bookmark, or when the synced folders change (another app version).
// The list and its bookmark are saved together, only when a sync succeeds: a sync that fails
// or is cut short leaves the old pair, and the next one asks again from there.

const FULL_LISTING_MS = 24 * 60 * 60 * 1000

interface Listing {
  files: Map<string, FileInfo> // path -> file, synced folders only
  cursor: string
  listedAt: number
  folders: string
  full: boolean // fetched whole (saved by replacing), else changes since the saved one
  changes: Change[] // not full: what to apply to the saved list
}

// Only files right inside one of the synced folders count (not history/, crypto.json, …)
function inFolders(path: string, folders: string[]) {
  const slash = path.lastIndexOf('/')
  return slash > 0 && folders.includes(path.slice(0, slash))
}

function applyChanges(listing: Listing, changes: Change[], folders: string[]) {
  for (const change of changes) {
    if (change.rev === null && folders.includes(change.path)) {
      // A whole folder deleted: Dropbox reports only the folder
      for (const path of listing.files.keys()) {
        if (!path.startsWith(change.path + '/')) continue
        listing.files.delete(path)
        listing.changes.push({ path, rev: null, modified: 0 })
      }
      continue
    }
    if (!inFolders(change.path, folders)) continue
    if (change.rev === null) listing.files.delete(change.path)
    else listing.files.set(change.path, { path: change.path, rev: change.rev, modified: change.modified })
    listing.changes.push(change)
  }
}

// quiet = the cursor the live listener (autoSync.ts) has been waiting on without hearing of a
// change: if it's the saved one, the saved list is used without asking Dropbox. A change the
// listener hasn't reported yet is safe: every write is conditional, so Dropbox refuses it and the
// retry asks (askedLess). And the listener, restarted after each sync, reports it right after.
// Never when the saved list misses this device's own last writes (listComplete): a card sent a
// moment ago would look removed by the other device.
async function remoteListing(folders: string[], quiet: string | null): Promise<Listing> {
  const saved = await db.syncListing.get('listing')
  const folderList = folders.join(',')
  if (saved && saved.folders === folderList && Date.now() - saved.listedAt < FULL_LISTING_MS) {
    const files = async () => new Map((await db.remoteFiles.toArray()).map((file) => [file.path, file]))
    if (listComplete && quiet === saved.cursor) {
      askedLess = true
      return { files: await files(), cursor: saved.cursor, listedAt: saved.listedAt, folders: folderList, full: false, changes: [] }
    }
    try {
      const { changes, cursor } = await changesSince(saved.cursor)
      const listing: Listing = { files: await files(), cursor, listedAt: saved.listedAt, folders: folderList, full: false, changes: [] }
      applyChanges(listing, changes, folders)
      return listing
    } catch (e) {
      if (!isCursorReset(e)) throw e
    }
  }
  const { files, cursor } = await listFiles(folders)
  const map = new Map(files.map((file) => [file.path, file]))
  return { files: map, cursor, listedAt: Date.now(), folders: folderList, full: true, changes: [] }
}

function saveListing(listing: Listing) {
  return db.transaction('rw', db.remoteFiles, db.syncListing, async () => {
    if (listing.full) {
      await db.remoteFiles.clear()
      await db.remoteFiles.bulkPut([...listing.files.values()])
    } else {
      // Each changed file as it is now in the list: still there, or gone
      const paths = [...new Set(listing.changes.map((change) => change.path))]
      await db.remoteFiles.bulkDelete(paths.filter((path) => !listing.files.has(path)))
      await db.remoteFiles.bulkPut(paths.filter((path) => listing.files.has(path)).map((path) => listing.files.get(path)!))
    }
    await db.syncListing.put({ name: 'listing', cursor: listing.cursor, listedAt: listing.listedAt, folders: listing.folders })
  })
}

const notePath = (id: string) => `/notes/${id}`
const deletedPath = (id: string) => `/deleted/${id}`
const attachmentPath = (id: string) => `/attachments/${id}`
const UNUSED_IMAGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 days, as long as note history keeps versions
const OLD_MARKER_MS = 90 * 24 * 60 * 60 * 1000 // 90 days

// A version that lost a conflict, kept as a note (see saveConflictCopy)
const conflictCopyId = (note: Note) => `${note.id}-c${note.updatedAt}`

// Images are stored without their file type; the first bytes tell which format it is
function imageType(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return 'image/gif'
  if (bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp' // "RIFF....WEBP"
  return ''
}

// Runs `handle` for each item, a few at a time, so downloads overlap (uploads and deletions still
// go one at a time, see dropbox.ts). Each item must not depend on another's outcome. After an
// error no new items start, the ones running finish, then the first error is thrown, so nothing
// of this sync is still running when it ends.
const AT_ONCE = 4

async function forEachAtOnce<T>(items: Iterable<T>, handle: (item: T) => Promise<void>) {
  const queue = [...items]
  const errors: unknown[] = [] // in the order they happened
  const worker = async () => {
    while (queue.length && !errors.length) {
      try {
        await handle(queue.shift()!)
      } catch (error) {
        errors.push(error)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker))
  if (errors.length) throw errors[0]
}

// Uploads in as few Dropbox writes as possible (uploadMany), then runs `saved` for each file
// Dropbox kept. Only then throws: the first error, or a RetrySoonError with `refused()` if Dropbox
// refused a file because it changed meanwhile (without `refused`, a refusal is fine).
async function uploadAll<T>(
  items: T[],
  fileOf: (item: T) => Promise<Upload>,
  saved: (item: T, rev: string) => Promise<void>,
  refused?: () => string,
) {
  const files: Upload[] = []
  for (const item of items) files.push(await fileOf(item))
  const { revs, error } = await uploadMany(files)
  let wasRefused = false
  for (const [i, rev] of revs.entries()) {
    if (rev) await saved(items[i], rev)
    else if (rev === null) wasRefused = true
  }
  if (error) throw error
  if (wasRefused && refused) throw new RetrySoonError(refused())
}

// The version of each note this device last sent (id -> its updatedAt), noted before sending. When
// the connection dies after Dropbox saved a note but before its answer, this tells that version
// from an edit made on the other device. In localStorage, as the app may be closed right then.
const SENDING_KEY = 'syncr.sync.sending'

let running = false
let askedLess = false // this sync used the saved file list without asking Dropbox (remoteListing)
let listComplete = false // the saved file list has everything this device wrote (step 7)

// sent() is called once everything is sent and received (the cloud turns green); the promise
// ends after the steps that only tidy up (images no longer used, skipping our own writes). They
// never fail the sync: what they leave undone, the next sync does.
// quiet: see remoteListing. news() is called early on if Dropbox has changes in the synced folders.
export async function syncNow(
  sent: (result: SyncResult) => void = () => {},
  quiet: string | null = null,
  news: () => void = () => {},
): Promise<SyncResult> {
  if (running) throw new Error(t('Sync is already running'))
  running = true
  askedLess = false
  try {
    return await runSync(sent, quiet, news)
  } catch (e) {
    // Dropbox wasn't as expected: the next sync fetches the whole file list, in case the saved one
    // is wrong. Not when this sync didn't ask: a change not reported yet explains it.
    if (e instanceof RetrySoonError && !askedLess) await db.syncListing.update('listing', { listedAt: 0 }).catch(() => {})
    throw e
  } finally {
    running = false
  }
}

async function runSync(sent: (result: SyncResult) => void, quiet: string | null, news: () => void): Promise<SyncResult> {
  const key = await getKey()
  if (!key) throw new Error(t('Enter your passphrase first'))
  const result: SyncResult = { uploaded: 0, downloaded: 0, deleted: 0, conflicts: 0, unreadable: 0, cursor: '' }

  // ---------- Encrypted read / write ----------

  async function noteFile(note: Note, mode: 'add' | { update: string }): Promise<Upload> {
    sending[note.id] = note.updatedAt
    write(SENDING_KEY, sending)
    const data: RemoteNote = { ...note, device: deviceName() }
    return { path: notePath(note.id), data: await encrypt(key!, new TextEncoder().encode(JSON.stringify(data))), mode }
  }

  async function noteSaved(note: Note, rev: string) {
    await db.synced.put({ id: note.id, rev, updatedAt: note.updatedAt })
    result.uploaded++
  }

  const noteChangedMessage = () => t('A note changed in Dropbox during sync')

  async function uploadNote(note: Note, mode: 'add' | { update: string }) {
    const file = await noteFile(note, mode)
    const rev = await upload(file.path, file.data, mode)
    if (!rev) throw new RetrySoonError(noteChangedMessage())
    await noteSaved(note, rev)
  }

  // An unreadable note counts as missing: nothing here is changed or replaced because of it
  async function downloadNote(id: string): Promise<RemoteNote | null> {
    const remote = await readFile<RemoteNote>(notePath(id), key!, result, id, (note) => note.id)
    return remote === UNREADABLE ? null : remote
  }

  // Saves a downloaded note locally without changing its dates.
  // localUpdatedAt = the local version this sync compared against (undefined: no local note).
  // Skipped if the user deleted or edited the note while this sync was running, so their
  // change is never overwritten: the next sync sends the deletion, or makes a conflict copy.
  async function storeNote(remote: RemoteNote, rev: string, localUpdatedAt: number | undefined) {
    const { device: _, ...note } = remote
    // Typed while it downloaded, and still waiting for its autosave: an edit like any other. Saved
    // now, it's seen just below; saved later, it would replace this version without a conflict copy.
    await savePendingEdits()
    const stored = await db.transaction('rw', db.notes, db.synced, db.deletions, async () => {
      if (await db.deletions.get(note.id)) return false
      if ((await db.notes.get(note.id))?.updatedAt !== localUpdatedAt) return false
      await db.notes.put(note)
      await db.synced.put({ id: note.id, rev, updatedAt: note.updatedAt })
      return true
    })
    if (stored) {
      result.downloaded++
      for (const image of imageIds(note.content)) used.add(image) // see step 0
    }
    return stored
  }

  // A note new here (from the other device, or back after being deleted here): tinted green
  async function storeNew(remote: RemoteNote, rev: string) {
    markGlow(remote.id, 'added')
    if (!(await storeNote(remote, rev, undefined))) unmarkGlow(remote.id)
  }

  // A newer version of a note this device has: tinted blue in the sidebar, its new words green
  async function storeEdit(remote: RemoteNote, rev: string, localUpdatedAt: number) {
    markGlow(remote.id, 'edited')
    const stored = await storeNote(remote, rev, localUpdatedAt)
    if (!stored) unmarkGlow(remote.id)
    return stored
  }

  // Keeps a version that lost a conflict, as a new note. Its id comes from the note and the
  // version's time, so a retry of the same conflict (the step after it failed or was skipped)
  // finds the copy already there instead of making a second one.
  // Returns 'new', 'existing' (made by the attempt that failed), or null (no copy: it's in
  // Dropbox already, or was deleted).
  async function saveConflictCopy(note: Note, device: string): Promise<'new' | 'existing' | null> {
    const id = conflictCopyId(note)
    if (remoteNotes.has(id) || remoteDeleted.has(id)) return null
    const when = `${yearDate(note.updatedAt)}, ${clockTime(note.updatedAt)}`
    const added = await db.transaction('rw', db.notes, db.deletions, async () => {
      if (await db.deletions.get(id)) return null
      if (await db.notes.get(id)) return false
      await db.notes.add({
        ...note,
        id,
        // i18n-ok: English in every language (user, 2026-11-09), so both devices name it the same
        title: `${noteTitle(note)} (conflict, ${device}, ${when})`,
        conflictOf: note.id, // for the comparison (ConflictCompare.tsx); syncs with the note
      })
      return true
    })
    if (added === null) return null
    for (const image of imageIds(note.content)) used.add(image) // see step 0
    // An existing one was made by the attempt that failed: still reported ("conflict copy created")
    result.conflicts++
    return added ? 'new' : 'existing'
  }

  // ---------- What's where ----------

  const remoteNotes = new Map<string, string>() // id -> rev
  const remoteDeleted = new Map<string, number>() // id -> when the marker was written
  const remoteAttachments = new Set<string>()
  const folders = recordFolders()
  const remoteRecords = new Map(folders.map(({ folder }) => [folder, new Map<string, string>()])) // folder -> id -> rev
  ownWrites.clear()
  const syncedFolders = [...NOTE_FOLDERS, ...folders.map(({ folder }) => `/${folder}`)]
  const listing = await remoteListing(syncedFolders, quiet)
  if (listing.full || listing.changes.length) news()
  listComplete = false // until step 7 has added what this sync writes
  const cursor = listing.cursor
  result.cursor = cursor
  for (const file of listing.files.values()) {
    const [, folder, id] = file.path.split('/')
    if (folder === 'notes') remoteNotes.set(id, file.rev)
    else if (folder === 'deleted') remoteDeleted.set(id, file.modified)
    else if (folder === 'attachments') remoteAttachments.add(id)
    else remoteRecords.get(folder)?.set(id, file.rev)
  }
  const synced = new Map((await db.synced.toArray()).map((s) => [s.id, s]))
  const isChangedLocally = (note: Note) => synced.get(note.id)?.updatedAt !== note.updatedAt
  const sending = read<Record<string, number>>(SENDING_KEY, {}) // see SENDING_KEY
  for (const [id, updatedAt] of Object.entries(sending)) {
    if (synced.get(id)?.updatedAt === updatedAt) delete sending[id] // its answer arrived
  }
  // Dropbox has a version this device sent or received before: nobody edited it there since
  const isKnownVersion = (remote: RemoteNote) =>
    [synced.get(remote.id)?.updatedAt, sending[remote.id]].includes(remote.updatedAt)
  const done = new Set<string>() // notes fully handled by an earlier step
  await countGlows(remoteNotes, remoteDeleted, synced, remoteRecords.get('cards')!)
  const imagesUsedIn = (notes: Note[]) => new Set(notes.flatMap((n) => imageIds(n.content)))
  // Board cards have pictures too. Deleted cards count while their row is kept (they can come
  // back): their pictures start their 30 days once the row is gone.
  const addCardImages = async () => {
    for (const card of await db.cards.toArray()) for (const image of imageIds(card.content)) used.add(image)
  }
  const localAttachments = new Set(await db.attachments.toCollection().primaryKeys())

  // ---------- 0. Images used on this device that Dropbox doesn't have yet ----------
  // Before the notes, so a note in Dropbox never points to a missing image.
  // Images no note uses (e.g. pasted, then undone) aren't uploaded.

  // The images the notes use: the only time this sync reads every note. Notes stored by this
  // sync add theirs (storeNote, saveConflictCopy, step 4). An edit made during the sync is seen
  // by the next one: until then an image may count as used a bit longer, never less.
  const used = imagesUsedIn(await db.notes.toArray())
  await addCardImages()
  const missingImages = [...used].filter((id) => !remoteAttachments.has(id) && localAttachments.has(id))
  // 20 at a time, so a first sync with many big images doesn't hold them all in memory
  for (let i = 0; i < missingImages.length; i += 20) {
    const images = (await db.attachments.bulkGet(missingImages.slice(i, i + 20))).filter((image) => image !== undefined)
    await uploadAll(
      images,
      async (image) => ({ path: attachmentPath(image.id), data: await encrypt(key, new Uint8Array(await image.blob.arrayBuffer())), mode: 'add' }),
      async () => {},
    )
    for (const image of images) remoteAttachments.add(image.id) // saved, or already there (refused)
  }

  // ---------- 1. Notes deleted on this device ----------

  for (const deletion of await db.deletions.toArray()) {
    const id = deletion.id
    const remoteRev = remoteNotes.get(id)
    const last = synced.get(id)
    const changedThere = remoteRev !== undefined && last !== undefined && remoteRev !== last.rev
    const remote = changedThere ? await downloadNote(id) : null
    const editedThere = changedThere && !(remote && isKnownVersion(remote))
    if (editedThere) {
      // Edited on the other device after our last sync: the edit wins, the note comes back
      // (First the marker, if an earlier try left one: it would hide the note, see step 3)
      if (remoteDeleted.delete(id)) await deleteFile(deletedPath(id))
      await db.deletions.delete(id) // otherwise storeNote() would skip it
      if (remote) await storeNew(remote, remoteRev)
    } else if (remoteRev || last) {
      // Was in Dropbox: leave a marker for other devices, then remove the note file, only if
      // it's still the version listed above
      if (!remoteDeleted.has(id)) {
        const marker = await encrypt(key, new TextEncoder().encode(JSON.stringify(deletion)))
        await upload(deletedPath(id), marker, 'overwrite')
      }
      if (remoteRev && !(await deleteFile(notePath(id), remoteRev))) {
        // Edited on the other device a moment ago (after the listing): the edit wins after all.
        // Not marked done: step 3 downloads it (with the listing's older rev, so the next sync
        // downloads it once more and stores the right rev).
        await deleteFile(deletedPath(id))
        remoteDeleted.delete(id)
        await db.transaction('rw', db.deletions, db.synced, async () => {
          await db.deletions.delete(id)
          await db.synced.delete(id)
        })
        continue
      }
      if (!remoteRev) await deleteFile(notePath(id))
      result.deleted++
    }
    // else: never synced, nothing to do in Dropbox
    done.add(id)
    await db.transaction('rw', db.deletions, db.synced, async () => {
      await db.deletions.delete(id)
      if (!editedThere) await db.synced.delete(id)
    })
  }

  // ---------- 2. Notes deleted on the other device ----------

  for (const id of remoteDeleted.keys()) {
    // An edit still waiting for its autosave counts as an edit (it beats the deletion)
    await savePendingEdits()
    const note = await db.notes.get(id)
    if (!note) continue
    if (isChangedLocally(note)) {
      // Edited here since the last sync: the edit wins. Upload it and remove the marker.
      await deleteFile(deletedPath(id))
      const remoteRev = remoteNotes.get(id)
      await uploadNote(note, remoteRev ? { update: remoteRev } : 'add')
    } else {
      // Unless it was edited here while this sync ran: then the next sync sends the edit
      markGlow(id, 'removed')
      const deleted = await db.transaction('rw', db.notes, db.synced, async () => {
        if ((await db.notes.get(id))?.updatedAt !== note.updatedAt) return false
        await db.notes.delete(id)
        await db.synced.delete(id)
        return true
      })
      if (deleted) result.deleted++
      else unmarkGlow(id)
    }
    done.add(id)
  }

  // Markers older than 90 days are removed: every device that synced since then has deleted
  // the note. (A device offline for longer would bring it back, as a normal note.)
  for (const [id, writtenAt] of remoteDeleted) {
    if (Date.now() - writtenAt > OLD_MARKER_MS) await deleteFile(deletedPath(id))
  }

  // ---------- 3. Notes in Dropbox ----------
  // A few notes at a time (each note is handled on its own)
  // Only notes changed on one side or the other, found by their dates alone (on the PC nothing
  // is decrypted for that). A note left out is unchanged on both sides: nothing to do. One
  // edited after this check is sent by the next sync (never overwritten: nothing is stored).

  await savePendingEdits() // an edit waiting for its autosave counts as an edit
  const localDates = new Map<string, number>()
  await db.notes.orderBy('updatedAt').eachKey((updatedAt, cursor) => localDates.set(cursor.primaryKey, updatedAt as number))
  const toCheck = [...remoteNotes].filter(([id, rev]) => {
    if (done.has(id)) return false
    // Its marker and its file both there: the device deleting it was cut off in between. Not a new
    // note: that device finishes at its next sync (or removes the marker, if it was edited meanwhile).
    if (localDates.get(id) === undefined && remoteDeleted.has(id)) return false
    const last = synced.get(id)
    return localDates.get(id) === undefined || localDates.get(id) !== last?.updatedAt || rev !== last?.rev
  })
  for (const id of remoteNotes.keys()) done.add(id)
  await forEachAtOnce(toCheck, async ([id, remoteRev]) => {
    // An edit still waiting for its autosave must count as a local change, or the downloaded
    // version would be stored, then overwritten by that save without a conflict copy
    await savePendingEdits()
    const local = await db.notes.get(id)
    const last = synced.get(id)

    if (!local) {
      // New from the other device
      const remote = await downloadNote(id)
      if (remote) await storeNew(remote, remoteRev)
      return
    }

    const changedHere = isChangedLocally(local)
    const changedThere = last?.rev !== remoteRev

    if (!changedThere) {
      if (changedHere) await uploadNote(local, { update: remoteRev })
      return
    }

    const remote = await downloadNote(id)
    if (!remote) return
    if (!changedHere || remote.updatedAt === local.updatedAt) {
      await storeEdit(remote, remoteRev, local.updatedAt)
      return
    }

    if (isKnownVersion(remote)) {
      // Only changed here. Noted first: if this upload fails too, the next sync still knows it
      await db.synced.put({ id, rev: remoteRev, updatedAt: remote.updatedAt })
      await uploadNote(local, { update: remoteRev })
      return
    }

    // Changed on both sides: the newest keeps the note
    if (local.updatedAt >= remote.updatedAt) {
      const { device, ...older } = remote
      await saveConflictCopy(older, device)
      await uploadNote(local, { update: remoteRev })
    } else {
      const copy = await saveConflictCopy(local, deviceName())
      // Edited here while this sync ran: nothing replaced, so no copy needed (the next sync
      // compares again, with the newer edit)
      if (!(await storeEdit(remote, remoteRev, local.updatedAt)) && copy) {
        if (copy === 'new') await db.notes.delete(conflictCopyId(local))
        result.conflicts--
      }
    }
  })

  // ---------- 4. New notes from this device (incl. conflict copies) ----------
  // Not in Dropbox yet. (Or it was, but its file is gone without a marker: upload it again.)
  // Found by their ids; only those notes are read.

  const newIds = (await db.notes.toCollection().primaryKeys()).filter((id) => !done.has(id))
  const newNotes = (await db.notes.bulkGet(newIds)).filter((note) => note !== undefined)
  for (const image of imagesUsedIn(newNotes)) used.add(image) // see step 0
  await uploadAll(newNotes, (note) => noteFile(note, 'add'), noteSaved, noteChangedMessage)

  // ---------- 4b. Settings, cards, games, alerts, Video tab (recordFolders above) ----------

  for (const { folder, sync } of folders) await sync(remoteRecords.get(folder)!, key, result)
  await addCardImages() // cards just received from other devices (see step 0)

  // ---------- 4d. Note history (historySync.ts) ----------
  // Never stops the sync: what isn't sent now is sent next time.

  try {
    await syncHistory(key)
  } catch (e) {
    console.warn('Note history sync failed', e)
  }

  // ---------- 5. Images used in notes and cards that this device doesn't have yet ----------
  // Checks all notes (`used`, step 0), so an image that wasn't in Dropbox yet last time arrives now.
  // `used` is shared with step 6 (neither step changes notes).

  const missing = [...used].filter((id) => !localAttachments.has(id) && remoteAttachments.has(id))
  await forEachAtOnce(missing, async (id) => {
    const raw = await download(attachmentPath(id))
    if (!raw) return
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = await decrypt(key, raw)
    } catch {
      result.unreadable++
      return
    }
    await db.attachments.put({ id, blob: blobFromBytes(bytes, imageType(bytes)), createdAt: Date.now() }) // see sealing.ts
    localAttachments.add(id)
    // Open notes show it right away (see image.ts)
    window.dispatchEvent(new Event('attachments-changed'))
  })

  // ---------- Everything is sent and received: the cloud turns green ----------
  // The steps below only tidy up. An error there doesn't fail the sync (the next one does them
  // again): images are checked again by their dates; a list not saved only means the next sync
  // asks Dropbox for more (every write is conditional, so an older list is safe).

  sent(result)
  try {
    await tidyUp()
  } catch (e) {
    console.warn('Sync clean-up failed', e)
  }
  return result

  async function tidyUp() {
    // ---------- 6. Clean up images no note or card uses anymore ----------
    // Deleted here and in Dropbox once no note or card on this device has used them for 30 days.
    // The wait keeps Undo working, gives other devices time to sync, and keeps the images of
    // older versions in note history (kept 30 days too). If another device
    // still uses the image, it uploads it again (step 0).

    // The dates are kept apart from the images (db.unusedImages), so the images are never opened here.
    await moveUnusedDates()
    const now = Date.now()
    const unused = new Map((await db.unusedImages.toArray()).map((mark) => [mark.id, mark.since]))
    for (const id of localAttachments) {
      const since = unused.get(id)
      if (used.has(id)) {
        if (since) await db.unusedImages.delete(id)
      } else if (!since) {
        await db.unusedImages.put({ id, since: now })
      } else if (now - since > UNUSED_IMAGE_MS) {
        if (remoteAttachments.has(id)) await deleteFile(attachmentPath(id))
        await db.transaction('rw', db.attachments, db.unusedImages, async () => {
          await db.attachments.delete(id)
          await db.unusedImages.delete(id)
        })
      }
    }
    // Dates of images that are gone
    await db.unusedImages.bulkDelete([...unused.keys()].filter((id) => !localAttachments.has(id)))

    // ---------- 6b. When this device last synced, for the others' Sync page (devices.ts) ----------
    // Before step 7, so this write is skipped like the others. Not written: the next sync tries again.

    try {
      await noteDeviceSync(key!, result.uploaded + result.downloaded + result.deleted + result.conflicts > 0)
    } catch (e) {
      console.warn('Could not note the time of this sync', e)
    }

    // ---------- 7. Skip our own changes when waiting for the next ones ----------
    // The cursor is from the listing, before this sync wrote anything, so Dropbox would report
    // our own writes as changes and start a second, useless sync. If everything changed since
    // then was written by us, the cursor moves on; anything else (the other device saved during
    // this sync) keeps the old one, so that change is still reported.

    // The saved file list moves on with the cursor (our writes added), so it always matches it.
    let complete = !ownWrites.size
    if (!complete) {
      try {
        const since = await changesSince(cursor)
        if (since.changes.every((change) => ownWrites.get(change.path) === change.rev)) {
          result.cursor = listing.cursor = since.cursor
          applyChanges(listing, since.changes, syncedFolders)
          complete = true
        }
      } catch (e) {
        // Keep the old cursor: at worst one extra sync. Dropbox forgot it (this sync may not have
        // asked, see remoteListing): the next one fetches the whole list.
        if (isCursorReset(e)) listing.listedAt = 0
        else console.warn('Dropbox changes since this sync not read', e)
      }
    }
    await saveListing(listing)
    listComplete = complete
  }
}

// Up to v0.65 each image kept its "unused since" date itself. Moved once to db.unusedImages (the
// image loses it, so moving again finds nothing): this is the last sync that opens every image.
const DATES_MOVED = 'syncr.unusedImagesMoved' // i18n-ok

async function moveUnusedDates() {
  if (localStorage.getItem(DATES_MOVED)) return
  for (const { id, unusedSince } of await db.attachments.toArray()) {
    if (!unusedSince) continue
    await db.transaction('rw', db.attachments, db.unusedImages, async () => {
      await db.unusedImages.put({ id, since: unusedSince })
      await db.attachments.update(id, { unusedSince: undefined })
    })
  }
  localStorage.setItem(DATES_MOVED, '1')
}

// A file in Dropbox that can't be decrypted or read (saved with another passphrase, put there by
// hand, …). Skipped and left as it is, so everything else still syncs; the user is told how many.
const UNREADABLE = Symbol('unreadable')

// `id`: the id its contents must have, the one in its name. Someone with access to the Dropbox
// can't read or make files without the passphrase, but could copy one over another (e.g. a
// note's file over another note's): such a file counts as unreadable too.
async function readFile<T>(path: string, key: CryptoKey, result: SyncResult, id: string, idOf: (data: T) => unknown) {
  const raw = await download(path)
  if (!raw) return null
  try {
    const data: T = JSON.parse(new TextDecoder().decode(await decrypt(key, raw)))
    // Dropbox lists names in lower case
    if (String(idOf(data)).toLowerCase() !== id.toLowerCase()) throw new Error('Not the file of this id') // i18n-ok: only caught below
    return data
  } catch {
    result.unreadable++
    return UNREADABLE
  }
}

// ---------- One file per record: settings, cards, games, … (step 4b) ----------

// What they have in common: syncedRev / syncedUpdatedAt remember what was synced last, and (not
// for settings) a deletion is a change like any other (deleted = true).
interface SyncedRecord {
  updatedAt: number
  deleted?: boolean
  restoredAt?: number // when a deleted record was deliberately brought back (re-added, Undo)
  syncedRev?: string
  syncedUpdatedAt?: number
}

// How many notes and Board items may change in this sync (new, deleted or edited): over 10,
// none is tinted (syncGlow.ts). Counted before anything is stored. Not with Animations off.
async function countGlows(
  remoteNotes: Map<string, string>,
  remoteDeleted: Map<string, number>,
  synced: Map<string, { rev: string }>,
  remoteCards: Map<string, string>,
) {
  if (!animationsOn()) return startGlows(Infinity)
  const notes = new Set(await db.notes.toCollection().primaryKeys())
  const cardRevs = new Map((await db.cards.toArray()).map((card) => [card.id, card.syncedRev]))
  let changes = 0
  for (const [id, rev] of remoteNotes) {
    if (notes.has(id) ? synced.get(id)?.rev !== rev : !remoteDeleted.has(id)) changes++ // edited, or new
  }
  for (const id of remoteDeleted.keys()) if (notes.has(id)) changes++
  for (const [id, rev] of remoteCards) if (cardRevs.get(id) !== rev) changes++
  startGlows(changes)
}

// Changed on both sides: which one stays? The newest, except for deletions: a deletion wins
// over an edit made on a device that hadn't received it yet (e.g. "Done" clicked on an old copy
// of a reminder that was deleted elsewhere). Only a deliberate restore made after the deletion
// (restoredAt, e.g. a removed game added again) beats it.
export function localWins(local: SyncedRecord, remote: SyncedRecord) {
  if (remote.deleted && !local.deleted) return (local.restoredAt ?? 0) > remote.updatedAt
  if (local.deleted && !remote.deleted) return (remote.restoredAt ?? 0) <= local.updatedAt
  // The same moment: the same version (sent before, but Dropbox's answer got lost), nothing to send
  return local.updatedAt > remote.updatedAt
}

const byId = (record: { id: string }) => record.id

// Syncs one table with its Dropbox folder (one encrypted file per record, named by idOf).
// Changed on both sides: the newest wins, so "deleted here, edited there" also goes to the newest.
// Gives back the ids removed here because another device removed them.
async function syncRecords<T extends SyncedRecord, TInsert>(
  table: Table<T, string, TInsert>,
  folder: string,
  remoteRevs: Map<string, string>, // id -> rev, from the Dropbox listing
  key: CryptoKey,
  result: SyncResult,
  idOf: (record: T) => string,
  removeWhenGone = true,
  glows = false,
) {
  const path = (id: string) => `/${folder}/${id}`
  const locals = new Map((await table.toArray()).map((record) => [idOf(record), record]))
  const ids = new Set([...remoteRevs.keys(), ...locals.keys()])
  const outgoing: { id: string; local: T; remoteRev: string | undefined }[] = [] // sent together below
  const gone: string[] = []
  // Not one of the records synced before is there: another Dropbox (another account, or its files
  // deleted by hand), not deletions. Nothing is removed here, everything is sent again.
  const syncedBefore = [...locals].filter(([, record]) => record.syncedRev)
  const otherDropbox = syncedBefore.length > 0 && syncedBefore.every(([id]) => !remoteRevs.has(id))
  // A few records at a time (each record is handled on its own)
  await forEachAtOnce(ids, async (id) => {
    const local = locals.get(id)
    const remoteRev = remoteRevs.get(id)
    const changedHere = local !== undefined && (otherDropbox || local.updatedAt !== local.syncedUpdatedAt)
    const changedThere = remoteRev !== undefined && remoteRev !== local?.syncedRev

    // Deleted before it was ever sent: nothing to tell the others. The row stays like other deleted
    // ones (Undo can bring it back), until it's old (removeOld).
    if (local?.deleted && !remoteRev && !local.syncedRev) return
    // Synced before and not in Dropbox anymore, and deleted or unchanged here (another device removed
    // an old deleted one): remove it here too. Otherwise it's new (or edited): uploaded below.
    if (removeWhenGone && local && !remoteRev && local.syncedRev && (local.deleted || !changedHere)) {
      const removed = await db.transaction('rw', table, async () => {
        if ((await table.get(id))?.updatedAt !== local.updatedAt) return false
        await table.delete(id)
        return true
      })
      if (removed) gone.push(id)
      return
    }
    if (!changedHere && !changedThere) return

    const remote = changedThere ? await readFile<T>(path(id), key, result, id, idOf) : null
    if (remote === UNREADABLE) return // left alone, not overwritten

    if (local && changedHere && (!remote || localWins(local, remote))) {
      outgoing.push({ id, local, remoteRev }) // this device's version is sent
    } else if (remote && remoteRev) {
      // Take the other device's version, unless it was changed here while this sync ran
      const shown = local !== undefined && !local.deleted
      const glow = !glows || shown === !remote.deleted ? null : shown ? 'removed' : 'added'
      if (glow) markGlow(id, glow)
      const stored = await db.transaction('rw', table, async () => {
        if ((await table.get(id))?.updatedAt !== local?.updatedAt) return false
        await table.put({ ...remote, syncedRev: remoteRev, syncedUpdatedAt: remote.updatedAt } as unknown as TInsert)
        return true
      })
      if (stored) result.downloaded++
      else if (glow) unmarkGlow(id)
    }
  })

  // This device's versions, in as few Dropbox writes as possible
  await uploadAll(
    outgoing,
    async ({ id, local, remoteRev }) => {
      const { syncedRev: _r, syncedUpdatedAt: _u, ...data } = local
      const encrypted = await encrypt(key, new TextEncoder().encode(JSON.stringify(data)))
      return { path: path(id), data: encrypted, mode: remoteRev ? { update: remoteRev } : 'add' }
    },
    async ({ id, local }, rev) => {
      await table.update(id, { syncedRev: rev, syncedUpdatedAt: local.updatedAt } as unknown as UpdateSpec<TInsert>)
      result.uploaded++
    },
    () => t('Something in /{folder} changed in Dropbox during sync', { folder }),
  )
  return gone
}
