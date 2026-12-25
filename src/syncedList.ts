import { liveQuery } from 'dexie'
import { changed, db } from './db'

// A synced setting that's one whole list, also kept in memory by its module (the lists of apps: Window
// Layout, Keyboard language, Performance overlay). The database tells each save a moment later: by
// then the list may have changed again, so what it tells about an older save is left out. Else the
// list would go back for an instant, and a change made just then would lose the one before it.
export function syncedList(name: string) {
  let newest = 0 // the last save's date
  return {
    async save(value: unknown) {
      const updatedAt = Math.max(Date.now(), newest + 1) // two in the same millisecond too
      newest = updatedAt
      const change = { value, updatedAt }
      try {
        if (!(await db.settings.update(name, change))) await db.settings.put({ name, ...change })
      } catch (error) {
        if (newest === updatedAt) newest = 0 // not saved: the database's list is the right one again
        throw error
      }
      changed()
    },
    // Now, then at each change, also the ones sync brings
    follow(apply: (value: unknown) => void) {
      liveQuery(() => db.settings.get(name)).subscribe((row) => {
        if ((row?.updatedAt ?? 0) >= newest) apply(row?.value)
      })
    },
  }
}
