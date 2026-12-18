import { useEffect, useState } from 'react'
import { read, write } from './localState'

// The air purifier's filter alert (PC): a card in the reminder pop-up (popupWindow.ts,
// BatteryCard.tsx) when the filter's life gets to Settings → Air purifier → Filter alert. Set by
// the main window from its latest reading (checkFilter in purifierLive.ts), kept in localStorage,
// which the pop-up reads too and follows through "storage" events (like the mouse battery's).
// Once per filter: when it first gets to the level (also at SyncR's start), again only after it
// went above it (a filter reset). Unlike the mouse battery, a restart doesn't warn again (a filter
// stays low for weeks), so that's kept in localStorage too. It goes when the filter is back above
// the level, the alert or the module is turned off, with ✕, or faded (Settings → Alerts → Emails' time).
export interface FilterAlert {
  percent: number
  at: number // when it first showed (ms)
}
export const FILTER_ALERT_KEY = 'syncr.airPurifier.filterAlert'
export const FILTER_ALERT_ID = 'purifier-filter-low' // its id in the pop-up's messages
export const FILTER_ARMED_KEY = 'syncr.airPurifier.filterArmed' // false: already warned for this filter

export const loadFilterAlert = () => read<FilterAlert | null>(FILTER_ALERT_KEY, null)

export function saveFilterAlert(alert: FilterAlert | null) {
  if (JSON.stringify(alert) === JSON.stringify(loadFilterAlert())) return
  write(FILTER_ALERT_KEY, alert)
  window.dispatchEvent(new Event('filter-alert-change')) // this window; others get "storage"
}

// ✕ or faded in the pop-up: the card goes, and stays gone until the filter is reset
export function closeFilterAlert() {
  saveFilterAlert(null)
}

// The card to show, kept current (also from the other window)
export function useFilterAlert() {
  const [alert, setAlert] = useState(loadFilterAlert)
  useEffect(() => {
    const refresh = () => setAlert(loadFilterAlert())
    const onStorage = (e: StorageEvent) => e.key === FILTER_ALERT_KEY && refresh()
    window.addEventListener('filter-alert-change', refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('filter-alert-change', refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return alert
}
