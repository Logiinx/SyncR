import { t } from './i18n'
import { noteTitle, type Card, type Note } from './db'
import { followNoteLink, noteLinkHref } from './noteLinks'
import type { MailAlert } from './mailAlerts'

// "Remind me…" on a note, a card or an email (their right-click menus): New event opens over the
// page with the title filled in (RemindWindow.tsx). The event keeps a hidden id of what it was made from
// ("note:<id>", calendarEvents.ts), so its preview can lead back there (EventPreview.tsx). Google gets
// that id and the title, never the content.

export type SourceKind = 'note' | 'card' | 'mail'

export interface RemindRequest {
  title: string
  source: string
}

export const REMIND_EVENT = 'remind-me' // i18n-ok

function remind(kind: SourceKind, id: string, title: string) {
  window.dispatchEvent(new CustomEvent<RemindRequest>(REMIND_EVENT, { detail: { title, source: `${kind}:${id}` } }))
}

export function readSource(source?: string): { kind: SourceKind; id: string } | null {
  const match = /^(note|card|mail):(.+)$/.exec(source ?? '')
  return match && { kind: match[1] as SourceKind, id: match[2] }
}

const LONGEST = 120 // a card's or note's first line can be a whole paragraph

function firstLine(text: string) {
  const line = text.split('\n').find((part) => part.trim() !== '')?.trim() ?? ''
  const letters = [...line] // never half an emoji
  return letters.length > LONGEST ? `${letters.slice(0, LONGEST).join('').trimEnd()}…` : line
}

// Nothing written yet: an empty title to fill in, not "Untitled"
export const noteReminderTitle = (note: Note) => (note.title || note.text.trim() ? firstLine(noteTitle(note)) : '')
export const cardReminderTitle = (card: Pick<Card, 'title' | 'text'>) => firstLine(card.title || card.text)
const mailReminderTitle = (mail: MailAlert) => (mail.subject === t('(no subject)') ? mail.from : mail.subject)

export const remindNote = (note: Note) => remind('note', note.id, noteReminderTitle(note))
export const remindCard = (card: Card) => remind('card', card.id, cardReminderTitle(card))
export const remindMail = (mail: MailAlert) => remind('mail', mail.id, mailReminderTitle(mail))

export const openSourceNote = (id: string) => void followNoteLink(noteLinkHref({ noteId: id, blockId: null }))

// The Board opens (App.tsx), then shows the card: Board.tsx takes it when it opens, or right away
// if it's already open
let cardToShow: string | null = null
export function openSourceCard(id: string) {
  cardToShow = id
  window.dispatchEvent(new Event('open-board'))
  window.dispatchEvent(new Event('show-card'))
}
export function takeCardToShow() {
  const id = cardToShow
  cardToShow = null
  return id
}
