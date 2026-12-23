import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { addToNote } from './addToNote'
import { isLocked, onLockChange } from './appLock'
import { syncSoon } from './autoSync'
import { createCard, db, noteTitle } from './db'
import { t } from './i18n'
import { read, write } from './localState'
import { isPcApp } from './platform'
import { textDoc } from './textDoc'

// The quick card (PC, Ctrl+Alt+N anywhere in Windows), the main window's side: its switch
// (Settings → App), and saving what its box sends, as a Board card or at the end of a note
// (quickCard.tsx: that page can't open the notes, it only gets their names). The shortcut and the
// box's window are in Rust (quick_card.rs).
// Kept on this device, never synced. On by default.

export interface QuickCardSettings {
  on: boolean
}

const KEY = 'syncr.quickCard'

let current: QuickCardSettings = { on: read<Partial<QuickCardSettings>>(KEY, {}).on !== false }
let started = false
const listeners = new Set<() => void>()

export function saveQuickCard(change: Partial<QuickCardSettings>) {
  current = { ...current, ...change }
  write(KEY, current)
  listeners.forEach((listener) => listener())
  send()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useQuickCard() {
  return useSyncExternalStore(subscribe, () => current)
}

function send() {
  if (!isPcApp()) return
  invoke('quick_card_config', { config: { on: current.on, locked: isLocked() || !started ? t('SyncR is locked') : null } }).catch(console.error)
}

// The PIN's screen shows at start (main.tsx): the shortcut only says so, until startQuickCard. Told
// with the switch off too: the player's "Note at 12:34…" opens the same box.
export const lockQuickCard = send

// Main window only (main.tsx), once the notes are open. It listens before the shortcut works.
export async function startQuickCard() {
  if (!isPcApp()) return
  await listen<QuickText>('quick-card-save', ({ payload }) => void save(payload))
  await listen('quick-card-notes', () => void sendNotes().catch(console.error))
  started = true
  onLockChange(send) // locked while SyncR runs (appLock.ts): the same
  send()
}

const NAME_MAX = 200 // characters: a note without a title is named by its whole first line
const BADGE_MAX = 40

// The box's list of places: the last changed first. Conflict copies aren't in it: one is deleted
// once its conflict is settled, and the text would go with it.
async function sendNotes() {
  const notes = await db.notes.orderBy('updatedAt').reverse().filter((note) => !note.conflictOf).toArray()
  await invoke('quick_card_notes', { notes: notes.map((note) => ({ id: note.id, title: noteTitle(note).slice(0, NAME_MAX) })) })
}

export interface QuickText {
  id: string // the text's own: sent twice, it's still saved once
  text: string
  note?: string | null // the note's id; none = a Board card
  moment?: Moment | null
}

// A moment of the video in the player ("Note at 12:34…", videoPlayer.ts)
export interface Moment {
  title: string
  url: string // plays from that second
  at: string // "12:34"
}

// The moment under the text: its address on a line of its own, which shows as a link card with the
// time (linkPreviews.ts, which keeps this setting). Link cards off here: its title above it.
function withMoment(text: string, moment?: Moment | null) {
  if (!moment) return text
  const noCards = read<{ style?: string }>('syncr.linkPreviews', {}).style === 'off'
  return [text, noCards && moment.title, moment.url].filter(Boolean).join('\n')
}

// Where each saved text went, by its id
const saved = new Map<string, string>()

// Saves it and tells where it went, in the badge's words. A note that's gone, or that couldn't
// take the text without changing something else in it: a Board card instead.
export async function saveQuickText({ id, text: words, note: noteId, moment }: QuickText) {
  const before = saved.get(id)
  if (before) return before
  const text = withMoment(words, moment)
  let place = t('Board')
  const note = noteId ? await db.notes.get(noteId) : undefined
  if (note && (await addToNote(note.id, id, text))) {
    const name = noteTitle(note)
    place = name.length > BADGE_MAX ? `${name.slice(0, BADGE_MAX).trimEnd()}…` : name
  } else {
    if (noteId) place = (await db.notes.get(noteId)) ? t('Board (note not changed)') : t('Board (note not found)')
    await createCard({ id, content: textDoc(text), text, priority: false })
  }
  saved.set(id, place)
  return place
}

// The box keeps the text until this answers. One at a time: the same one may come twice in a row.
let last: Promise<void> = Promise.resolve()
function save(sent: QuickText) {
  last = last.then(async () => {
    let place: string | null = null
    try {
      place = await saveQuickText(sent)
      syncSoon()
    } catch (error) {
      console.error('Quick card not saved', error)
    }
    invoke('quick_card_saved', { id: sent.id, place }).catch(console.error)
  })
}
