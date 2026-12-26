import { useSyncExternalStore } from 'react'
import { liveQuery } from 'dexie'
import { useLiveQuery } from 'dexie-react-hooks'
import { COLORS } from './cardColors'
import { changed, db } from './db'

// The Video tab's sections (Queue and Rewatch, Settings → Video, user 2026-11-25; From your follows
// and Added by you went with To watch's column, 2026-12-08): each one's color from the note palette,
// synced (an old saved color for those two is ignored). Colors off: their icons in neutral gray.
// (The thin line beside a section's videos, with its on/off, went with the old lists, 2026-12-09.)
const SETTING = 'videosections' // lower case: Dropbox lists file names in lower case

export type SectionName = 'queue' | 'rewatch'

export interface SectionColors {
  on: boolean
  colors: Record<SectionName, string> // a palette id (cardColors.ts): 'blue', …
}

const DEFAULTS: SectionColors = {
  on: true,
  colors: { queue: 'blue', rewatch: 'green' },
}

// What was saved, with the defaults for anything missing or unknown (an older or newer version)
function valid(value: unknown): SectionColors {
  const saved = (value ?? {}) as Partial<SectionColors>
  const colors = { ...DEFAULTS.colors }
  for (const name of Object.keys(colors) as SectionName[]) {
    const color = saved.colors?.[name]
    if (COLORS.some(({ id }) => id === color)) colors[name] = color as string
  }
  return { on: saved.on !== false, colors }
}

const load = async () => valid((await db.settings.get(SETTING))?.value)

export const useSectionColors = () => useLiveQuery(load, [])

// A section's color for its rows' CSS (--video-<name>, set below; the defaults are in index.css)
export const sectionColor = (name: SectionName) => `var(--video-${name})` // i18n-ok

// Sets --video-<name>
function apply({ on, colors }: SectionColors) {
  const root = document.documentElement
  for (const [name, color] of Object.entries(colors)) {
    root.style.setProperty(`--video-${name}`, on ? `var(--text-${color})` : 'var(--text-dim)')
  }
}

export async function saveSectionColors(change: Partial<SectionColors>) {
  const next = { ...(await load()), ...change }
  apply(next) // right away, not when the database has answered
  const row = { value: next, updatedAt: Date.now() }
  if (!(await db.settings.update(SETTING, row))) await db.settings.put({ name: SETTING, ...row })
  changed()
}

// Once the database is open: follows the saved colors, also when sync brings them from another device
export function followSectionColors() {
  liveQuery(() => db.settings.get(SETTING)).subscribe((row) => apply(valid(row?.value)))
}

// To watch's order (user, 2026-11-28; since 2026-12-08 only your folders and playlists, the column's
// own lines, older keys skipped; since 2026-12-09 the folders inside folders too), by their ids, as
// dragged (videoDrag.ts). Rewatch's: its folders' (the old Rewatch list's Queue and Rewatch keys are
// skipped). Each synced like the colors. A new folder or playlist (not in it yet) goes at the end;
// what's gone is skipped. Kept here too, so a drop shows at once.
const ORDERS = { towatch: 'videoorder', rewatch: 'videorewatchorder' } as const // lower case, see SETTING
export type OrderName = keyof typeof ORDERS
let orders: Record<OrderName, string[]> = { towatch: [], rewatch: [] }
const orderListeners = new Set<() => void>()
function setOrder(name: OrderName, next: string[]) {
  orders = { ...orders, [name]: next }
  for (const listener of orderListeners) listener()
}
const validOrder = (value: unknown) => (Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : [])

export const useSectionOrder = (name: OrderName) => useSyncExternalStore((listener) => {
  orderListeners.add(listener)
  return () => orderListeners.delete(listener)
}, () => orders[name])

// present: what there is now, in the default order
export function inOrder(saved: string[], present: string[]) {
  const kept = saved.filter((key) => present.includes(key))
  return [...kept, ...present.filter((key) => !kept.includes(key))]
}

// One level of folders put in a new order (ids: all of that level's, as dropped), within the whole
// saved order (since 2026-12-09 also the folders inside folders, each level ordered by it): each
// takes a place one of them had, those not saved yet go just after the last. Other levels' keys,
// and the playlists among Rewatch's, stay where they are.
export function withLevelOrder(saved: string[], ids: string[]) {
  const slots = saved.flatMap((key, i) => (ids.includes(key) ? [i] : []))
  const next = [...saved]
  slots.forEach((slot, k) => (next[slot] = ids[k]))
  next.splice(slots.length ? slots[slots.length - 1] + 1 : next.length, 0, ...ids.slice(slots.length))
  return next
}

// A folder put last inside another (inside: those there, in their order). It keeps its place among the
// ones it leaves: it still shows there until its move is saved, and mustn't jump meanwhile.
export function withLastInside(saved: string[], inside: string[], id: string) {
  const rest = saved.filter((key) => !inside.includes(key))
  const at = rest.includes(id) ? rest.indexOf(id) : rest.length
  return [...rest.slice(0, at), ...inside, id, ...rest.slice(at + 1)]
}

export async function saveSectionOrder(name: OrderName, next: string[]) {
  setOrder(name, next) // right away, before the database answers
  const row = { value: next, updatedAt: Date.now() }
  if (!(await db.settings.update(ORDERS[name], row))) await db.settings.put({ name: ORDERS[name], ...row })
  changed()
}

// Once the database is open, like the colors
export function followSectionOrder() {
  for (const name of Object.keys(ORDERS) as OrderName[]) {
    liveQuery(() => db.settings.get(ORDERS[name])).subscribe((row) => setOrder(name, validOrder(row?.value)))
  }
}
