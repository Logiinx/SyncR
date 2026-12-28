import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { isPcApp } from './platform'
import { type View, verdict } from './virustotalAnswer'

// VirusTotal's cards in the PC pop-up (VirusTotalPopup.tsx): an upload whose window was closed, and a
// result nobody saw yet. Rust keeps them (virustotal_jobs.rs) and says when they change; the pop-up and
// the main window (is the pop-up needed) then ask for them. The list in Settings (VirusTotalFiles.tsx)
// comes the same way. Files' names are never saved on this PC.

export interface VirusTotalCard {
  id: number
  name: string
  at: number // ms
  size: number
  view: View
}

// A list Rust keeps, asked for again when it says so, while something shows it
function rustList(command: string, event: string) {
  let list: VirusTotalCard[] = []
  let started = false
  let asked = 0 // only the newest answer counts
  const listeners = new Set<() => void>()

  async function load() {
    const ask = ++asked
    const now = await invoke<VirusTotalCard[] | null>(command)
    if (!now || ask !== asked || JSON.stringify(now) === JSON.stringify(list)) return
    list = now
    listeners.forEach((listener) => listener())
  }
  const refresh = () => {
    if (listeners.size > 0) void load().catch(console.error)
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (started) refresh()
    else if (isPcApp()) {
      started = true
      // Asked once it listens: a change in between isn't missed
      listen(event, refresh).then(refresh, console.error)
    }
    return () => {
      listeners.delete(listener)
    }
  }
  return () => useSyncExternalStore(subscribe, () => list)
}

export const useVirusTotalCards = rustList('virustotal_cards', 'virustotal-cards')
// Settings → VirusTotal: what goes on, then the last results. at: since when.
export const useVirusTotalFiles = rustList('virustotal_files', 'virustotal-files')

const act = (command: string) => (id: number) => void invoke(command, { id }).catch(console.error)
// In Settings' list, on a file whose line is open
export const lookVirusTotalAgain = act('virustotal_look')
export const uploadToVirusTotal = act('virustotal_upload')
export const rescanVirusTotal = act('virustotal_rescan')
export const openVirusTotalPage = act('virustotal_page')
// Explorer with the file selected, or its folder. Fails when the folder is gone too.
export const showVirusTotalFolder = (id: number) => invoke('virustotal_folder', { id })
// While the user sees that list, a result needs no card
export const setVirusTotalListShown = (shown: boolean) => void invoke('virustotal_list_shown', { shown }).catch(console.error)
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
