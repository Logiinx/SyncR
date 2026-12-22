import { popularUpcoming, type UpcomingGame } from './igdb'

// The Games calendar's list, kept while SyncR runs so switching views doesn't ask IGDB each time.
// SyncR can stay open for days: a list from an earlier day, or over 6 hours old, is loaded again
// when the calendar is opened or looked at again (GameCalendar.tsx).

const MAX_AGE = 6 * 60 * 60 * 1000

let list: UpcomingGame[] | null = null
let loadedAt = 0
let loading: Promise<UpcomingGame[]> | null = null

// The last list loaded, even an old one: shown while a newer one loads
export const lastUpcoming = () => list

// The list, loaded again when it's old. If that fails, the last one is kept and the next call tries again.
export function freshUpcoming(): Promise<UpcomingGame[]> {
  const now = Date.now()
  const sameDay = new Date(now).toDateString() === new Date(loadedAt).toDateString()
  if (list?.length && sameDay && now - loadedAt < MAX_AGE) return Promise.resolve(list)
  loading ??= popularUpcoming()
    .then((found) => {
      // Hundreds of games, then none: IGDB's hiccup, not the truth
      if (found.length === 0 && list?.length) throw new Error('IGDB sent an empty calendar') // i18n-ok
      loadedAt = now
      return (list = found)
    })
    .finally(() => (loading = null))
  return loading
}
