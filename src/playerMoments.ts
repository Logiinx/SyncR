import { invoke } from './invoke'
import type { JSONContent } from '@tiptap/react'
import { liveQuery } from 'dexie'
import { grayColors } from './appearance'
import { isLocked, onLockChange } from './appLock'
import { db } from './db'
import { t } from './i18n'
import { wordsIn } from './textDoc'
import { videoClock } from './videoPositions'

// The open video's saved moments, for the player's right-click menu (its "Moments" line; mockup
// video-moments-menu.html 1A + 2A). They are private words and pictures, and YouTube's page is not
// ours: it's only told how many there are. The list is a page of its own, in a frame
// (src-tauri/player/moments.html), which that page can't read; video_window.rs holds it for the frame.

export interface SavedMoment {
  at: number // seconds
  words: string
  image: string | null // its attachment
  picture: string | null // without one: the address of the video's own picture
}

// All of a video's moments in these notes and cards, by time. The same one twice (its card copied to
// another note) counts once.
export function momentsIn(contents: (JSONContent | null | undefined)[], video: string): SavedMoment[] {
  const found = new Map<string, SavedMoment>()
  const look = (node: JSONContent) => {
    if (node.type !== 'videoMoments') return node.content?.forEach(look)
    if (node.attrs?.video !== video) return
    for (const { attrs, content } of node.content ?? []) {
      const words = (content ?? []).map(wordsIn).join(' ').replace(/\s+/g, ' ').trim()
      const moment = { at: attrs?.at ?? 0, words, image: attrs?.image ?? null, picture: attrs?.picture ?? null }
      found.set(JSON.stringify(moment), moment)
    }
  }
  for (const content of contents) if (content) look(content)
  return [...found.values()].sort((a, b) => a.at - b.at)
}

// The picture as the list shows it (64 × 36, twice that for sharp screens), about 4 KB
const SMALL = { width: 128, height: 72 }
const small = new Map<string, string>() // the open video's, by attachment
async function smallPicture(id: string) {
  const made = small.get(id)
  if (made) return made
  const saved = await db.attachments.get(id)
  if (!saved) return null // not here yet (sync)
  const bitmap = await createImageBitmap(saved.blob)
  const canvas = document.createElement('canvas')
  canvas.width = SMALL.width
  canvas.height = SMALL.height
  const context = canvas.getContext('2d')!
  context.imageSmoothingQuality = 'high'
  // Fills the box, what's too much is cut on both sides
  const scale = Math.max(SMALL.width / bitmap.width, SMALL.height / bitmap.height)
  const [width, height] = [bitmap.width * scale, bitmap.height * scale]
  context.drawImage(bitmap, (SMALL.width - width) / 2, (SMALL.height - height) / 2, width, height)
  bitmap.close()
  const address = canvas.toDataURL('image/jpeg', 0.8)
  small.set(id, address)
  return address
}

let watched: { video: string; stop: () => void } | null = null
let latest: SavedMoment[] = []
let turn = 0 // the last send: one still making its pictures is dropped, also once another video plays

async function send() {
  if (!watched) return
  const { video } = watched
  const mine = ++turn
  // Locked (appLock.ts): none, like the notes themselves
  const moments = isLocked() ? [] : latest
  const items = await Promise.all(
    moments.map(async ({ at, words, image, picture }) => {
      const shown = image ? await smallPicture(image).catch(() => null) : picture
      return { at, time: videoClock(at), words, picture: shown }
    }),
  )
  if (mine !== turn) return
  const list = { items, noWords: t('No words'), colors: grayColors(['--bg', '--hover', '--text', '--text-dim']) }
  const open = await invoke<boolean>('video_player_moments', { video, count: items.length, list }).catch((error) => {
    console.error('Moments not sent to the player', error)
    return true
  })
  // The window was closed: nothing to keep up to date any more
  if (open === false && mine === turn) stop()
}

function stop() {
  turn++
  watched?.stop()
  watched = null
  latest = []
  small.clear()
}

let hearsLock = false
// Called once the player's window has this video. Also kept up to date while it plays: a moment just
// noted, or changed by sync, and a picture that synced after its note.
export function watchMoments(video: string) {
  if (!hearsLock) onLockChange(() => void send())
  hearsLock = true
  stop()
  // Not a conflict's copy: the same moments again
  const reading = liveQuery(async () => {
    const [notes, cards] = await Promise.all([db.notes.toArray(), db.cards.toArray()])
    const moments = momentsIn([...notes.filter((note) => !note.conflictOf), ...cards.filter((card) => !card.deleted)].map((one) => one.content), video)
    const pictures = await db.attachments.where('id').anyOf(moments.flatMap(({ image }) => image ?? [])).primaryKeys()
    return { moments, pictures }
  }).subscribe({
    next: (read) => {
      const now = JSON.stringify(read)
      if (now === before) return
      before = now
      latest = read.moments
      void send()
    },
    error: (error) => console.error('Moments not read', error),
  })
  let before = ''
  watched = { video, stop: () => reading.unsubscribe() }
}
