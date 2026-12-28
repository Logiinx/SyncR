import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isPcApp } from './platform'
import { type View, verdict } from './virustotalAnswer'

// VirusTotal's cards in the PC pop-up (VirusTotalPopup.tsx): an upload whose window was closed, and a
// result nobody saw yet. Rust keeps them (virustotal_jobs.rs) and says when they change; the pop-up and
// the main window (is the pop-up needed) then ask for them. Files' names are never saved on this PC.

export interface VirusTotalCard {
  id: number
  name: string
  at: number // ms
  view: View
}

let cards: VirusTotalCard[] = []
let started = false
let asked = 0 // only the newest answer counts
const listeners = new Set<() => void>()

async function load() {
  const ask = ++asked
  const now = await invoke<VirusTotalCard[]>('virustotal_cards')
  if (ask !== asked || JSON.stringify(now) === JSON.stringify(cards)) return
  cards = now
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  if (!started && isPcApp()) {
    started = true
    const refresh = () => void load().catch(console.error)
    // Asked once it listens: a change in between isn't missed
    listen('virustotal-cards', refresh).then(refresh, console.error)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useVirusTotalCards = () => useSyncExternalStore(subscribe, () => cards)

const act = (command: string) => (id: number) => void invoke(command, { id }).catch(console.error)
export const openVirusTotalCard = act('virustotal_open') // its window, with that file
export const cancelVirusTotalUpload = act('virustotal_cancel')
export const closeVirusTotalCard = act('virustotal_card_closed') // ✕, dragged aside or faded: an upload goes on

// Something found, or no answer: it stays until the user closes it (user: 2A)
const stays = ({ view }: VirusTotalCard) => view.at === 'problem' || (view.at === 'answer' && (view.answer.kind !== 'known' || verdict(view.answer) !== 'clean'))

// A card's key among the pop-up's fading cards (ReminderPopup.tsx). `version`: once uploaded and
// checked, its delay starts again.
const FADE_PREFIX = 'virustotal:' // i18n-ok
export const virusTotalFadeKey = (id: number) => FADE_PREFIX + id
export const virusTotalIdOf = (key: string) => (key.startsWith(FADE_PREFIX) ? Number(key.slice(FADE_PREFIX.length)) : null)
export const virusTotalFadeCards = (list: VirusTotalCard[]) =>
  list.map((card) => ({ key: virusTotalFadeKey(card.id), opened: stays(card), version: card.at }))
