import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { animationsOn, EASE_CLOSE, play, TIMING } from './animations'
import { currentZoom } from './appearance'
import { EDGE, edgeScroll } from './edgeScroll'
import { addedFirst, type FeedVideo } from './video'
import { moveToFolder } from './videoFolders'
import { changePlaylist } from './videoPlaylists'
import { flowMoves } from './videoFlow'
import { BIG_CARDS, leaveQueue, placeInQueue } from './videoQueue'

// The Queue on top of the list (VideoView's queueBoxOf)
const QUEUE_BOX = 'video-queue-top'

// The Queue's places: the big cards, then the small ones in lines, and one more at the end for a video
// dragged in. Measured before any card moves: one going from a big place to a small one changes size,
// so the cards can't say where the places are during a drag. bottom: its line's, as titles take 1 or 2 lines.
interface Slot { x: number; y: number; width: number; height: number; bottom: number; big: boolean }
function slotsOf(list: HTMLElement, cards: HTMLElement[]): Slot[] {
  const slots = cards.map((el, i) => ({ x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight, bottom: 0, big: i < BIG_CARDS }))
  for (const slot of slots) slot.bottom = Math.max(...slots.filter((other) => other.y === slot.y).map((other) => other.y + other.height))
  const last = slots[slots.length - 1]
  if (!last) return slots
  const style = getComputedStyle(list)
  const gap = parseFloat(style.columnGap) || 0
  const perRow = Number(list.dataset.perRow)
  const small = slots.length - BIG_CARDS // how many small ones there are
  const newLine = small >= 0 && small % perRow === 0
  return [...slots, {
    ...last,
    big: small < 0,
    width: small === 0 ? (list.clientWidth - gap * (perRow - 1)) / perRow : last.width,
    x: newLine ? slots[0].x : last.x + last.width + gap,
    y: newLine ? last.bottom + (parseFloat(style.rowGap) || 0) : last.y,
  }]
}

// Which place a point is on (half the gap around it too); past the last one: how many there are
const HALF_GAP = 7 // px, .video-queue-top's gap
function slotAt(slots: Slot[], at: { x: number; y: number }, list: HTMLElement) {
  const x = Math.min(at.x, list.clientWidth - 1)
  const place = slots.findIndex((slot) => at.y < slot.bottom + HALF_GAP && x < slot.x + slot.width + HALF_GAP)
  return place < 0 ? slots.length : place
}

// A card to another place, from its own. Between a big and a small one it takes that size at once
// (never scaled: blurry text), its own place keeping its columns and its height (the margin): the
// others' places don't move.
function toSlot(el: HTMLElement, from: Slot, to: Slot) {
  if (el.classList.contains('big') !== to.big) {
    el.classList.toggle('big', to.big)
    el.style.width = el.style.marginBottom = el.style.gridColumn = ''
    if (from.big !== to.big) {
      el.style.gridColumn = from.big ? 'span var(--per-row)' : 'span 3' // i18n-ok, as in index.css
      el.style.width = `${to.width}px`
      el.style.marginBottom = `${from.height - el.offsetHeight}px`
    }
  }
  slideBy(el, from, to)
}

// Every card back in its own place and size
function resetCards(list: HTMLElement) {
  list.querySelectorAll<HTMLElement>('[data-queue-group]').forEach((el, i) => {
    el.style.transform = el.style.width = el.style.marginBottom = el.style.gridColumn = ''
    el.classList.toggle('big', i < BIG_CARDS)
    el.classList.remove('pushed-out')
  })
}

// To watch's folder buttons (VideoView's folderButtons), pinned over the list: places to drop a video
// on. The mouse is on them by its height only: beside them is still their line.
const BUTTONS = '.video-chips'
const BUTTON = '.video-chip'
const buttonsOf = (page: HTMLElement) => page.querySelector<HTMLElement>(BUTTONS)
function onButtons(buttons: HTMLElement | null, y: number) {
  const box = buttons?.getBoundingClientRect()
  return !!box && y >= box.top && y < box.bottom
}
const buttonAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<HTMLElement>(BUTTON) ?? null

// The mouse in the list's own pixels (offsetLeft / offsetTop: no scroll, no transforms), from the
// lifted row measured without its transform; the mouse is in the screen's (zoom)
function listPoint(row: HTMLElement, x: number, y: number) {
  const box = row.getBoundingClientRect()
  return { x: row.offsetLeft + (x - box.left) / currentZoom(), y: row.offsetTop + (y - box.top) / currentZoom() }
}


function slideBy(el: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : ''
}


// While a video that can join the Queue is lifted, VideoView turns its bar into a strip to drop
// it on (the Queue's end). drops counts drops into and out of the Queue: the list then skips its
// adding and removing animations (the rows are already where they go).
let lifted = false
let drops = 0
// The folder a dragged video rests on (data-opens: it has folders inside): VideoView shows those
// meanwhile, so they can take it too (user, 2026-12-25)
let opened: string | null = null
const listeners = new Set<() => void>()
function changed(next: { lifted?: boolean; dropped?: boolean; opened?: string | null }) {
  lifted = next.lifted ?? lifted
  if (next.opened !== undefined) opened = next.opened
  if (next.dropped) drops++
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useVideoLifted = () => useSyncExternalStore(subscribe, () => lifted)
export const useQueueDrops = () => useSyncExternalStore(subscribe, () => drops)
export const useOpenedByDrag = () => useSyncExternalStore(subscribe, () => opened)

const OPEN_AFTER_MS = 500 // the mouse resting on a folder button before it opens
function restOpens() {
  let on: string | undefined
  let since = 0
  return {
    // Called on each frame with the button under the mouse. It stays open until another opens.
    at(button: HTMLElement | null) {
      const id = button?.dataset.opens
      if (id !== on) [on, since] = [id, performance.now()]
      else if (id && id !== opened && performance.now() - since > OPEN_AFTER_MS) changed({ opened: id })
    },
    end: () => opened !== null && changed({ opened: null }),
  }
}

// Press and drag a video row onto a folder (buttons with data-drop-folder: VideoView's folderButtons),
// or onto To sort to take it out of its folder. toQueue: it can also go into the Queue (one the
// Queue would show, not in it yet). A playlist's video (episode) only goes into the Queue.
// onLift: once it's lifted (several others picked: they drop, it goes alone).
export function dragVideo(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { toQueue, episode, onLift }: {
  toQueue?: boolean
  episode?: boolean
  onLift?: () => void
}) {
  dragToFolder(event, {
    from: video.folderId,
    accepts: folderRowFor(video, episode),
    move: (folderId) => moveToFolder(video, folderId).then(() => {}),
    toQueue: toQueue ? (before, after) => placeInQueue(video.id, before, after) : undefined,
    onLift,
  })
}

// The folder buttons a video can be dropped on: your own folders and To sort. A playlist's video: none.
// A song (Music) only out of its folder: your folders don't take it (Music's own are in its menu).
export const folderTakes = (video: FeedVideo, episode: boolean, folderId: string | null) => !episode && (!video.music || !folderId)
const folderRowFor = (video: FeedVideo, episode?: boolean) => (el: HTMLElement) => folderTakes(video, !!episode, el.dataset.dropFolder || null)

// Several picked videos dragged at once (user, 2026-12-15; mockup video-selection-bar-2.html 3A + 4A):
// the pressed row follows the mouse as a stack with their count, the other picked rows stay faint in
// place. A place takes them when at least one of them can go there (a lit button says how many); the
// others stay where they are (onFolder / onQueue get the ones that go, VideoView says why the rest
// stayed). Into the Queue they go together, in the order shown.
export function dragPicked(event: ReactPointerEvent<HTMLElement>, picked: { video: FeedVideo; episode: boolean }[], { toQueue, onFolder, onQueue }: {
  toQueue: FeedVideo[] // those that can join the Queue
  onFolder: (folderId: string | null, going: FeedVideo[]) => Promise<void>
  onQueue: (going: FeedVideo[], before: string | null, after: string | null) => void
}) {
  const going = (folderId: string | null) => picked.filter(({ video, episode }) => folderTakes(video, episode, folderId) && video.folderId !== folderId).map(({ video }) => video)
  const takes = (el: HTMLElement) => (el.dataset.queueHead !== undefined ? toQueue.length : going(el.dataset.dropFolder || null).length)
  const page = event.currentTarget.closest('.page')
  dragToFolder(event, {
    from: null,
    accepts: (el) => takes(el) > 0,
    move: (folderId) => onFolder(folderId, going(folderId)),
    toQueue: toQueue.length ? (before, after) => onQueue(toQueue, before, after) : undefined,
    many: {
      count: picked.length,
      takes,
      along: [...(page?.querySelectorAll<HTMLElement>('.video-row.picked') ?? [])].filter((el) => el !== event.currentTarget),
    },
  })
}

// A playlist's heading: only into your own folders. Out of one is by right-click.
export function dragPlaylist(event: ReactPointerEvent<HTMLElement>, playlistId: string, from: string | null) {
  dragToFolder(event, {
    from,
    accepts: (el) => !!el.dataset.dropFolder,
    move: (folderId) => changePlaylist(playlistId, { folderId }),
  })
}

// The Queue sits under the page's top edge, where the mouse comes in or goes to the bar's strip, which
// would scroll its cards away from under it: over it, the page scrolls only once the mouse has stayed
// near an edge a moment.
const EDGE_WAIT_MS = 300
function waitingEdgeScroll() {
  let since = 0 // when the mouse came near an edge
  let last = 0 // the last frame it was near one (none for a while: it went away meanwhile)
  return (box: HTMLElement, pointerY: number) => {
    const now = performance.now()
    const { top, bottom } = box.getBoundingClientRect()
    if (pointerY >= top + EDGE && pointerY <= bottom - EDGE) return
    if (now - last > 100) since = now
    last = now
    if (now - since > EDGE_WAIT_MS) edgeScroll(box, pointerY)
  }
}

// Press and drag one of the Queue's videos to change its place among them (data-queue-group): the
// ones it passes slide one place to make room, like the Board's cards. With the mouse under the Queue
// it leaves it: dimmed, the others close up. A copy follows the mouse, over the folder buttons too.
// Out over a folder button it can go to (as dragVideo's), it goes into that folder too (user, 2026-11-30);
// back loose, an added video shows first among them, as if added now (addedFirst).
export function dragInQueue(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { episode, onLift }: {
  episode?: boolean
  onLift?: () => void // as dragVideo's
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || (event.target as HTMLElement).closest('.video-row-action')) return
  const row = event.currentTarget
  const list = row.closest<HTMLElement>('.video-list')
  const page = row.closest<HTMLElement>('.page')
  const rows = list ? [...list.querySelectorAll<HTMLElement>(`[data-queue-group="${row.dataset.queueGroup}"]`)] : []
  if (!list || !page) return

  const scrollQueue = waitingEdgeScroll()
  const index = rows.indexOf(row)
  const others = rows.filter((el) => el !== row)
  let slots: Slot[] = [] // once it's lifted
  const startX = event.clientX
  const startY = event.clientY
  const grab = startY - row.getBoundingClientRect().top
  const grabX = startX - row.getBoundingClientRect().left
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let place = index // how many of the others end up above it
  let out = false // under the Queue: leaves it
  let copy: HTMLElement | null = null // its copy over everything (liftCopy)
  let over: HTMLElement | null = null // the folder row it would go into
  const accepts = folderRowFor(video, episode)
  const folderOf = (el: HTMLElement) => el.dataset.dropFolder || null
  const buttons = buttonsOf(page)
  const opening = restOpens()
  const buttonTakes = (el: HTMLElement) => el.dataset.dropFolder !== undefined && accepts(el) && folderOf(el) !== video.folderId

  // As dragToFolder's: lit when it would change the video's folder
  function setOver(el: HTMLElement | null) {
    if (el !== over) {
      over?.classList.remove('drop-into')
      over = el
    }
    over?.classList.toggle('drop-into', !!over && folderOf(over) !== video.folderId)
  }

  // Each frame, as the page can scroll under a mouse that doesn't move. Places are measured in the
  // list's own pixels (offsetTop: no scroll, no transforms), the mouse in the screen's (zoom).
  function tick() {
    if (!row.isConnected) return end()
    const listBottom = list!.getBoundingClientRect().bottom
    const under = pointerY > listBottom // it leaves, the page scrolls there
    const overButtons = onButtons(buttons, pointerY)
    if (overButtons) {
      // Nothing scrolls while aiming at a button
    } else if (under) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? listBottom)
    else scrollQueue(page!, pointerY)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    const dy = (pointerY - grab - top) / currentZoom()
    const dx = (pointerX - grabX - left) / currentZoom()
    const at = listPoint(row, pointerX, pointerY)
    row.style.transform = `translate(${dx}px, ${dy}px)`
    if (copy) copy.style.transform = `translate(${(pointerX - startX) / currentZoom()}px, ${(pointerY - startY) / currentZoom()}px)`
    // Over the buttons: only one that takes it takes it out of the Queue
    const button = overButtons ? buttonAt(pointerX, pointerY) : null
    const target = button && buttonTakes(button) ? button : null
    opening.at(button)
    out = overButtons ? !!target : under
    row.classList.toggle('leaving', out)
    copy?.firstElementChild!.classList.toggle('leaving', out)
    for (const el of buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? []) el.classList.toggle('no-drop', !buttonTakes(el))
    setOver(target)
    place = overButtons ? index : Math.min(slotAt(slots, at, list!), others.length) // not on one that takes it: back to its place
    // Each of the others to its place in the new order (out: they close up behind it)
    others.forEach((el, k) => toSlot(el, slots[k < index ? k : k + 1], slots[out || k < place ? k : k + 1]))
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    onLift?.()
    slots = slotsOf(list!, rows).slice(0, rows.length)
    row.classList.add('lifted')
    list!.classList.add('dragging', 'reordering')
    buttons?.classList.add('dragging')
    liftCopy()
    tick()
  }

  // A copy of the row, fixed over everything, follows the mouse; the row itself stays hidden where
  // it's moved to
  function liftCopy() {
    const zoom = currentZoom()
    const box = row.getBoundingClientRect()
    const holder = document.createElement('ul')
    holder.className = 'video-list video-cards video-top-copy'
    Object.assign(holder.style, { left: `${box.left / zoom}px`, top: `${box.top / zoom}px`, width: `${box.width / zoom}px` })
    const li = row.cloneNode(true) as HTMLElement
    li.style.transform = ''
    holder.append(li)
    copy = holder
    page!.append(holder)
    row.classList.add('copied')
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && end()

  function end(e?: Event) {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    if (!started) return
    // Where it's let go, not where the last frame saw it (moved and let go within one frame)
    if (e instanceof PointerEvent && e.type === 'pointerup' && row.isConnected) {
      pointerX = e.clientX
      pointerY = e.clientY
      tick()
      cancelAnimationFrame(frame)
    }
    // The click that ends a drag mustn't also open the video
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const from = row.style.transform
    const target = over
    setOver(null)
    copy?.remove()
    row.classList.remove('lifted', 'leaving', 'copied')
    list!.classList.remove('dragging')
    buttons?.classList.remove('dragging')
    for (const el of buttons?.querySelectorAll(BUTTON) ?? []) el.classList.remove('no-drop')
    opening.end()
    const id = (el: HTMLElement | undefined) => el?.dataset.queueId ?? null
    if (e?.type === 'pointerup' && (out || place !== index)) {
      // Drawn in the new order at once, then the transforms go without sliding (already in place)
      flushSync(() => {
        if (out) {
          leaveQueue([id(row)!])
          changed({ dropped: true })
        } else placeInQueue(id(row)!, id(others[place]), id(others[place - 1]))
      })
      if (out) {
        const folderId = target ? folderOf(target) : video.folderId
        if (folderId !== video.folderId) void moveToFolder(video, folderId)
        if (!folderId && video.added) void addedFirst(video.id)
      }
      list!.classList.add('settling')
      resetCards(list!)
      requestAnimationFrame(() => list!.classList.remove('settling', 'reordering'))
      return
    }
    // Not moved: the others slide back (CSS), and so does it. Its end is taken off, or it would
    // hold the row still next time.
    resetCards(list!)
    window.setTimeout(() => list!.classList.remove('reordering'), 200)
    if (animationsOn()) {
      const back = play(row, [{ transform: from }, { transform: 'none' }], TIMING.closeSmall)
      if (back) back.onfinish = () => back.cancel()
    }
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}

// The row follows the mouse, over the folder buttons and the Queue too. from = the folder it's in
// (null: none). toQueue: it can go into the Queue too (dragVideo), and puts it there (before / after:
// the Queue's videos around the gap): over its box they open a gap where it would go; over the bar's
// strip, that lights up like a folder (it goes at the end). many: several picked go with it
// (dragPicked): takes = how many a place takes (a lit one says "+3"), along = the other picked rows,
// faint meanwhile.
function dragToFolder(event: ReactPointerEvent<HTMLElement>, { from, accepts, move: moveTo, toQueue, many, onLift }: {
  from: string | null
  accepts: (row: HTMLElement) => boolean
  move: (folderId: string | null) => Promise<void>
  toQueue?: (before: string | null, after: string | null) => void
  many?: { count: number; takes: (el: HTMLElement) => number; along: HTMLElement[] }
  onLift?: () => void
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || (event.target as HTMLElement).closest('.video-row-action')) return
  const row = event.currentTarget
  const list = row.closest<HTMLElement>('.video-list')
  const page = row.closest<HTMLElement>('.page')
  const folderOf = (el: HTMLElement) => el.dataset.dropFolder || null
  const changesPlace = (el: HTMLElement) => el.dataset.queueHead !== undefined || (many ? many.takes(el) > 0 : folderOf(el) !== from)
  // A folder button takes it when it changes its place; those without a drop (playlists, channels): never
  const buttons = page && buttonsOf(page)
  const opening = restOpens()
  const buttonTakes = (el: HTMLElement) => el.dataset.dropFolder !== undefined && accepts(el) && changesPlace(el)
  // No button it can go to, and not for the Queue: nowhere to go (Watched has no buttons)
  if (!list || !page || (!toQueue && ![...(buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? [])].some(buttonTakes))) return

  // The Queue, its gap opens there (none while a search finds nothing in it: only the strip then)
  const queueBox = toQueue ? page.querySelector<HTMLElement>(`.${QUEUE_BOX}`) : null
  const scrollQueue = waitingEdgeScroll()
  const lists = queueBox ? [list, queueBox] : [list]
  const startX = event.clientX
  const startY = event.clientY
  const grab = startY - row.getBoundingClientRect().top
  const grabX = startX - row.getBoundingClientRect().left
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let over: HTMLElement | null = null
  let spot: QueueSpot | null = null
  let gapAt = -1 // the Queue's place the gap opens at (-1: none)
  let slots: Slot[] = [] // the Queue's, one more than its videos

  // Where it would go in the Queue, the mouse over it: the place it's on (data-queue-group), or
  // anywhere in an empty one
  function queueSpot(box: HTMLElement): QueueSpot {
    const rows = [...box.querySelectorAll<HTMLElement>('[data-queue-group]')]
    if (!rows.length) return { head: box.querySelector<HTMLElement>('.video-queue-drop')! }
    // Measured once, and again if a video came or left meanwhile
    if (slots.length !== rows.length + 1) {
      resetCards(box)
      gapAt = -1
      slots = slotsOf(box, rows)
    }
    const mouse = listPoint(box.querySelector<HTMLElement>('.video-queue-head')!, pointerX, pointerY)
    return { rows, place: Math.min(slotAt(slots, mouse, box), rows.length) }
  }

  // The gap: the Queue's videos from there move one place on. The last may start a new line, or go
  // under "N more" when that's all that shows (data-room).
  function openGap(next: QueueSpot | null) {
    const at = next && 'rows' in next ? next.place : -1
    if (!queueBox || at === gapAt) return
    gapAt = at
    if (!next || !('rows' in next)) return resetCards(queueBox)
    const room = Number(queueBox.dataset.room ?? Infinity)
    next.rows.forEach((el, j) => {
      const to = j < next.place ? j : j + 1
      toSlot(el, slots[j], slots[to])
      el.classList.toggle('pushed-out', to >= room)
    })
  }

  function setOver(el: HTMLElement | null) {
    if (el !== over) {
      over?.classList.remove('drop-into')
      if (over) delete over.dataset.take
      over = el
    }
    if (!over) return
    const lit = changesPlace(over)
    over.classList.toggle('drop-into', lit)
    if (many && lit) over.dataset.take = `+${many.takes(over)}` // i18n-ok
  }

  // Several: the row as a stack with their count (the app's count badge, bigger) on its top right
  // corner. The badge is over everything and kept in view: a row as wide as the list dragged to the
  // right has its corner past the window's edge.
  let badge: HTMLElement | null = null
  function liftMany(on: boolean) {
    if (!many) return
    row.classList.toggle('lifted-many', on)
    badge?.remove()
    badge = null
    if (!on) return
    badge = document.createElement('span')
    badge.className = 'count-badge drag-count'
    badge.textContent = String(many.count)
    page!.append(badge)
  }
  // Over the folder buttons, which hide the row: next to the mouse
  function placeBadge(byMouse: boolean) {
    if (!badge) return
    const zoom = currentZoom()
    if (byMouse) return void Object.assign(badge.style, { left: `${pointerX / zoom + 12}px`, top: `${pointerY / zoom + 12}px` })
    const box = row.getBoundingClientRect()
    const right = Math.min(box.right / zoom, page!.getBoundingClientRect().right / zoom - 16)
    Object.assign(badge.style, { left: `${right - badge.offsetWidth + 8}px`, top: `${box.top / zoom - 8}px` })
  }

  // Each frame, as the page can scroll and rows can open under a mouse that doesn't move
  function tick() {
    if (!row.isConnected) return end()
    // The bar's strip (VideoView) takes it to the Queue's end: no scrolling over it, the page
    // scrolls up just under it instead
    const strip = toQueue ? page!.querySelector<HTMLElement>('.video-queue-strip') : null
    const onStrip = !!strip && pointerY < strip.getBoundingClientRect().bottom
    // The buttons are pinned over what scrolls under them, the Queue is above them
    const overButtons = !onStrip && onButtons(buttons, pointerY)
    const overQueue = !!queueBox && !onStrip && !overButtons && pointerY < queueBox.getBoundingClientRect().bottom
    if (overQueue) scrollQueue(page!, pointerY)
    else if (!onStrip && !overButtons) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? strip?.getBoundingClientRect().bottom)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    row.style.transform = `translate(${(pointerX - grabX - left) / currentZoom()}px, ${(pointerY - grab - top) / currentZoom()}px)`
    placeBadge(overButtons)
    // The buttons that can't take it fade (again each time: opening a folder draws them again)
    for (const el of buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? []) el.classList.toggle('no-drop', !buttonTakes(el))
    const button = overButtons ? buttonAt(pointerX, pointerY) : null
    opening.at(button)
    spot = onStrip ? { head: strip! } : overQueue ? queueSpot(queueBox!) : null
    openGap(spot)
    setOver(spot ? ('head' in spot ? spot.head : null) : button && buttonTakes(button) ? button : null)
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    onLift?.()
    row.classList.add('lifted')
    liftMany(true)
    for (const el of many?.along ?? []) el.classList.add('along') // the other picked rows faint
    for (const el of lists) el.classList.add('dragging', 'reordering')
    buttons?.classList.add('dragging')
    // The bar's strip shows at once, to be measured
    if (toQueue) flushSync(() => changed({ lifted: true }))
    tick()
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && end()

  function end(e?: Event) {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    if (!started) return
    // Where it's let go, not where the last frame saw it (moved and let go within one frame)
    if (e instanceof PointerEvent && e.type === 'pointerup' && row.isConnected) {
      pointerX = e.clientX
      pointerY = e.clientY
      tick()
      cancelAnimationFrame(frame)
    }
    // The click that ends a drag mustn't also open the video
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const from = row.style.transform
    const target = over
    const into = e?.type === 'pointerup' ? spot : null
    const toFolder = e?.type === 'pointerup' && !into && !!target && changesPlace(target)
    setOver(null)
    liftMany(false)
    for (const el of lists) el.classList.remove('dragging')
    buttons?.classList.remove('dragging')
    for (const el of buttons?.querySelectorAll(BUTTON) ?? []) el.classList.remove('no-drop')
    opening.end()
    // Several: those that went stay faint until the list closes up without them; the others come back
    // when the picks drop (VideoView, once moved), or now when nothing was dropped
    if (!toFolder && !into) for (const el of many?.along ?? []) el.classList.remove('along')
    if (toFolder) {
      openGap(null)
      if (toQueue) changed({ lifted: false })
      window.setTimeout(() => lists.forEach((el) => el.classList.remove('reordering')), 200)
      const moved = moveTo(folderOf(target))
      landInFolder(row, from, moved, buttons)
      if (many) void moved.catch(() => {}).then(() => window.setTimeout(() => many.along.forEach((el) => el.classList.contains('closing') || el.classList.remove('along')), LAND_WAIT_MS))
      return
    }
    row.classList.remove('lifted')
    row.style.transform = ''
    if (into) {
      // Drawn in the Queue at once, then the gap goes without sliding (already in place)
      const id = (el: HTMLElement | undefined) => el?.dataset.queueId ?? null
      flushSync(() => {
        if ('head' in into) toQueue!(null, null)
        else toQueue!(id(into.rows[into.place]), id(into.rows[into.place - 1]))
        changed({ lifted: false, dropped: true })
      })
      if (many) for (const el of many.along) el.classList.remove('along')
      for (const el of lists) el.classList.add('settling')
      if (queueBox) resetCards(queueBox)
      requestAnimationFrame(() => lists.forEach((el) => el.classList.remove('settling', 'reordering')))
      return
    }
    openGap(null)
    if (toQueue) changed({ lifted: false })
    window.setTimeout(() => lists.forEach((el) => el.classList.remove('reordering')), 200)
    slideBack(row, from)
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}

// Not moved: it slides back. Its end is taken off, or it would hold the row still next time.
function slideBack(row: HTMLElement, from: string) {
  if (!animationsOn()) return
  const back = play(row, [{ transform: from }, { transform: 'none' }], TIMING.closeSmall)
  if (back) back.onfinish = () => back.cancel()
}

// Dropped on a folder: it stays where it was let go until the list is redrawn, instead of jumping
// back to its place first ("landed somewhere a bit messy", user 2026-12-15). Leaving the list
// (useListItems shrinks it out: the same element, marked closing), its place closes up empty while
// a copy where it was dropped fades. Still shown (All videos, a channel): it slides back.
const LAND_WAIT_MS = 100 // the list redraws a few frames after the move is saved (~40 ms in the pane)
// The folder buttons stay over it meanwhile (.landing), as while it was dragged.
function landInFolder(row: HTMLElement, from: string, moved: Promise<void>, buttons: HTMLElement | null) {
  buttons?.classList.add('landing')
  const landed = () => buttons?.classList.remove('landing')
  let since = 0
  const settle = (now: number) => {
    if (!row.isConnected) return landed() // gone without shrinking (many at once, animations off)
    if (row.classList.contains('closing')) return void fadeAt(row).then(landed, landed)
    since ||= now
    if (now - since < LAND_WAIT_MS) return void requestAnimationFrame(settle)
    row.classList.remove('lifted')
    row.style.transform = ''
    slideBack(row, from)
    window.setTimeout(landed, TIMING.closeSmall)
  }
  void moved.catch(() => {}).then(() => requestAnimationFrame(settle))
}

// A copy where it was dropped fades (over the others, as the lifted row was); the row itself, in its
// place, shrinks out empty
function fadeAt(row: HTMLElement): Promise<unknown> {
  const copy = row.cloneNode(true) as HTMLElement
  copy.inert = true
  Object.assign(copy.style, { position: 'absolute', top: `${row.offsetTop}px`, left: `${row.offsetLeft}px`, width: `${row.offsetWidth}px`, margin: '0' })
  row.after(copy)
  row.classList.remove('lifted')
  row.classList.add('sent')
  row.style.transition = 'none' // straight to its place (the list's .reordering slides rows)
  row.style.transform = ''
  return copy
    .animate([{ opacity: 1 }, { opacity: 0 }], { duration: TIMING.closeSmall, easing: EASE_CLOSE, fill: 'forwards' })
    .finished.finally(() => copy.remove())
}

type QueueSpot = { head: HTMLElement } | { rows: HTMLElement[]; place: number }

// To watch's folder buttons (VideoView's folderButtons, user 2026-12-25; the column of names before): a
// folder pressed and dragged. Its button lifts and follows the mouse; those of its line slide to where
// they'd go once it's dropped, from line to line when the width needs it (videoFlow.ts). It never leaves
// its level that way (up a level: right-click Move out). The mouse on the middle half of another
// folder's button (data-nest, one canNest takes): into it, that button blue, the dragged one just under
// its name, the others back in place. Places are measured once, from the line's own corner (in CSS
// pixels: no zoom), so they stay right while the page scrolls. Esc puts it back.
export function dragFolder(event: ReactPointerEvent<HTMLElement>, { reorder, canNest, nest }: {
  reorder: (ids: string[]) => void // the level's folders, in their new order
  canNest: (id: string) => boolean
  nest: (id: string) => void
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse') return
  const chip = event.currentTarget
  const line = chip.parentElement
  const buttons = chip.closest<HTMLElement>(BUTTONS)
  if (!line || !buttons) return
  const items = [...line.children] as HTMLElement[] // the line's folders and what's around them
  const level = items.filter((el) => el.dataset.block !== undefined)
  const others = level.filter((el) => el !== chip)
  const index = level.indexOf(chip)
  const startX = event.clientX
  const startY = event.clientY
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let place = index // where it goes among the others
  let into: HTMLElement | null = null
  let targets: HTMLElement[] = []
  type Box = { left: number; top: number; width: number; height: number }
  let own: Box = { left: 0, top: 0, width: 0, height: 0 }
  let otherBoxes: Box[] = []
  let targetBoxes: Box[] = []
  let widths: number[] = [] // the line's items', margins included
  let room = 0
  let gap = 0
  let rowStep = 0
  const inside = (box: Box, x: number, y: number) => y >= box.top && y < box.top + box.height && x > box.left + box.width / 4 && x < box.left + (box.width * 3) / 4

  // A screen place in the line's own pixels
  function inLine(x: number, y: number) {
    const corner = line!.getBoundingClientRect()
    return { x: (x - corner.left) / currentZoom(), y: (y - corner.top) / currentZoom() }
  }

  function tick() {
    if (!chip.isConnected) return end()
    const at = inLine(pointerX, pointerY)
    const target = targetBoxes.findIndex((box) => inside(box, at.x, at.y))
    into = target < 0 ? null : targets[target]
    for (const el of targets) el.classList.toggle('drop-into', el === into)
    if (into) {
      place = index
      for (const el of items) if (el !== chip) el.style.transform = ''
      const box = targetBoxes[target]
      chip.style.transform = `translate(${box.left + 14 - own.left}px, ${box.top + box.height - 4 - own.top}px)`
    } else {
      const zoom = currentZoom()
      chip.style.transform = `translate(${(pointerX - startX) / zoom}px, ${(pointerY - startY) / zoom}px)`
      // Before the first one it's over (left of its middle) or above
      place = otherBoxes.findIndex((box) => at.y < box.top || (at.y < box.top + box.height && at.x < box.left + box.width / 2))
      if (place < 0) place = others.length
      const from = items.indexOf(chip)
      const moves = flowMoves(widths, from, from + place - index, room, gap, rowStep)
      items.forEach((el, k) => {
        if (el !== chip) el.style.transform = moves[k].x || moves[k].y ? `translate(${moves[k].x}px, ${moves[k].y}px)` : ''
      })
    }
    frame = requestAnimationFrame(tick)
  }

  function lift() {
    const zoom = currentZoom()
    const boxOf = (el: HTMLElement): Box => {
      const box = el.getBoundingClientRect()
      const corner = inLine(box.left, box.top)
      return { left: corner.x, top: corner.y, width: box.width / zoom, height: box.height / zoom }
    }
    own = boxOf(chip)
    otherBoxes = others.map(boxOf)
    const style = getComputedStyle(line!)
    gap = parseFloat(style.columnGap) || 0
    rowStep = own.height + (parseFloat(style.rowGap) || 0)
    room = line!.getBoundingClientRect().width / zoom - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    widths = items.map((el) => {
      const { marginLeft, marginRight } = getComputedStyle(el)
      return el.getBoundingClientRect().width / zoom + parseFloat(marginLeft) + parseFloat(marginRight)
    })
    targets = [...buttons!.querySelectorAll<HTMLElement>(`${BUTTON}[data-nest]`)].filter((el) => el !== chip && canNest(el.dataset.nest!))
    targetBoxes = targets.map(boxOf)
    buttons!.classList.add('dragging', 'reordering')
    chip.classList.add('lifted')
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    lift()
    tick()
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && end()

  function end(e?: Event) {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    if (!started) return
    // Where it's let go (as dragToFolder's)
    if (e instanceof PointerEvent && e.type === 'pointerup' && chip.isConnected) {
      pointerX = e.clientX
      pointerY = e.clientY
      tick()
      cancelAnimationFrame(frame)
    }
    // The click that ends a drag mustn't also pick the folder
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const dropped = e?.type === 'pointerup'
    for (const el of targets) el.classList.remove('drop-into')
    // Without the slide: everything shows in its new place at once, nothing slides back
    buttons!.classList.remove('dragging', 'reordering')
    chip.classList.remove('lifted')
    for (const el of items) if (el !== chip) el.style.transform = ''
    if (dropped && into) {
      // It stays shown under that folder until the buttons are drawn with it inside
      nest(into.dataset.nest!)
      window.setTimeout(() => (chip.style.transform = ''), 1000)
      return
    }
    chip.style.transform = ''
    if (dropped && place !== index) {
      const ids = others.map((el) => el.dataset.block!)
      ids.splice(place, 0, chip.dataset.block!)
      // Drawn in the new order at once; the list skips its animations (moved, not added)
      flushSync(() => {
        reorder(ids)
        changed({ dropped: true })
      })
    }
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}
