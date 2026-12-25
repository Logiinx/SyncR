import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { animationsOn, EASE_CLOSE, play, TIMING } from './animations'
import { currentZoom } from './appearance'
import { EDGE, edgeScroll } from './edgeScroll'
import { addedFirst, type FeedVideo } from './video'
import { moveToFolder } from './videoFolders'
import { changePlaylist } from './videoPlaylists'
import { flowMoves } from './videoFlow'
import { leaveQueue, placeInQueue } from './videoQueue'

// The grid (VideoView's grid / list switch): a tile follows the mouse sideways too, and the others
// move by places in reading order (left to right, then down), from line to line when needed.
// The Queue on top and New (VideoView's queueBoxOf, newBoxOf) are too: their cards side by side.
const QUEUE_TOP = 'video-queue-top'
const NEW_BOX = 'video-new-box'
const isGrid = (list: HTMLElement) => ['grid', QUEUE_TOP, NEW_BOX].some((name) => list.classList.contains(name))

// The Queue's first video is big, on the left, its cards on the right (under it in a narrow window).
// It never slides to a card's place, far smaller: a video going first puts a blue frame around it
// (.steps-down), and the cards make room for it.
const NEXT_UP = 'next-up'
const isNext = (el: HTMLElement | undefined) => !!el?.classList.contains(NEXT_UP)
// Its columns: how many the cards have, and whether the big one has its own beside them
function queueColumns(list: HTMLElement) {
  const style = getComputedStyle(list)
  const all = style.gridTemplateColumns.split(' ').length
  return { beside: all > 1, cards: Math.max(1, all - 1), gap: parseFloat(style.columnGap) || 0 }
}

// Which of the Queue's videos (all, or without the dragged one) a point comes before; none: how many
// there are. On the big one's side: first.
function queuePlace(videos: HTMLElement[], at: { x: number; y: number }, list: HTMLElement) {
  const { beside, cards, gap } = queueColumns(list)
  const drop = list.querySelector<HTMLElement>('.video-queue-drop')
  if (drop && inside(drop, at)) return videos.length
  const big = list.querySelector<HTMLElement>(`.${NEXT_UP}`)
  if (beside && big && at.x < big.offsetLeft + big.offsetWidth + gap / 2) return 0
  const small = beside ? videos.filter((el) => !isNext(el)) : videos
  const place = cards > 1 ? tileBefore(small, at) : small.findIndex((el) => at.y < el.offsetTop + el.offsetHeight / 2)
  return place < 0 ? videos.length : videos.indexOf(small[place])
}
const inside = (el: HTMLElement, at: { x: number; y: number }) =>
  at.x >= el.offsetLeft && at.x < el.offsetLeft + el.offsetWidth && at.y >= el.offsetTop && at.y < el.offsetTop + el.offsetHeight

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

// Which tile a point comes before (-1: after them all): above its line, or on it left of its middle
function tileBefore(tiles: HTMLElement[], at: { x: number; y: number }) {
  return tiles.findIndex((el) => at.y < el.offsetTop || (at.y < el.offsetTop + el.offsetHeight && at.x < el.offsetLeft + el.offsetWidth / 2))
}

// Where a run of tiles' n-th place is (the first starts a line, after its header); one past the
// last = the next column, or the start of a new line under it
function slotOf(tiles: HTMLElement[], n: number, list: HTMLElement) {
  if (n < tiles.length) return { x: tiles[n].offsetLeft, y: tiles[n].offsetTop }
  if (list.classList.contains(QUEUE_TOP)) {
    const { beside, cards, gap } = queueColumns(list)
    const last = tiles[tiles.length - 1]
    if (n === 1) return beside ? { x: last.offsetLeft + last.offsetWidth + gap, y: last.offsetTop } : { x: last.offsetLeft, y: last.offsetTop + last.offsetHeight }
    if ((n - 1) % cards === 0) return { x: tiles[1].offsetLeft, y: last.offsetTop + last.offsetHeight }
    return { x: last.offsetLeft + last.offsetWidth + gap, y: last.offsetTop }
  }
  const style = getComputedStyle(list)
  const columns = style.gridTemplateColumns.split(' ')
  const last = tiles[tiles.length - 1]
  if (n % columns.length === 0) return { x: tiles[0].offsetLeft, y: last.offsetTop + last.offsetHeight + (parseFloat(style.rowGap) || 0) }
  return { x: last.offsetLeft + parseFloat(columns[0]) + (parseFloat(style.columnGap) || 0), y: last.offsetTop }
}

function slideBy(el: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : ''
}

// The Queue's big video, when another takes its place: framed, not moved
const stepDown = (el: HTMLElement, on: boolean) => el.classList.toggle('steps-down', on)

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
// or onto To sort to take it out of its folder. toQueue: it can also go
// into the Queue (one the Queue would show, not in it yet); leaves: it then leaves its place (a
// loose To watch video). A playlist's video (episode) only goes into the Queue.
// onLift: once it's lifted (several others picked: they drop, it goes alone).
export function dragVideo(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { toQueue, episode, onLift }: {
  toQueue?: { leaves: boolean }
  episode?: boolean
  onLift?: () => void
}) {
  dragToFolder(event, {
    from: video.folderId,
    accepts: folderRowFor(video, episode),
    move: (folderId) => moveToFolder(video, folderId).then(() => {}),
    queue: toQueue && { leaves: toQueue.leaves, place: (before, after) => placeInQueue(video.id, before, after) },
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
    queue: toQueue.length ? { leaves: false, place: (before, after) => onQueue(toQueue, before, after) } : undefined,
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

// The Queue: a list of its own over the list, with its own scrollbar
const QUEUE_COLUMN = 'video-queue-column'

// The Queue on top: the mouse crosses its bottom edge to come in or go out, which would scroll its
// cards away from under it. It scrolls only once the mouse has stayed near an edge a moment.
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

// Press and drag a Queue row up or down to change its place, among its own group's rows
// (data-queue-group): the ones it passes slide one place to make room, like the Board's cards.
// With the mouse under its box it leaves the Queue: dimmed, the others close up. The box would cut
// off a row leaving it: a copy follows the mouse.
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

  const split = list.classList.contains(QUEUE_COLUMN)
  const onTop = list.classList.contains(QUEUE_TOP) // under its box: it leaves, the page scrolls there
  const scrollQueue = onTop ? waitingEdgeScroll() : edgeScroll
  const index = rows.indexOf(row)
  const others = rows.filter((el) => el !== row)
  const grid = isGrid(list)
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
    const underTop = onTop && pointerY > listBottom
    const overButtons = onButtons(buttons, pointerY)
    if (overButtons) {
      // Nothing scrolls while aiming at a button
    } else if (underTop) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? listBottom)
    else if (split) scrollQueue(list!, pointerY)
    else edgeScroll(page!, pointerY)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    const dy = (pointerY - grab - top) / currentZoom()
    const dx = grid || buttons ? (pointerX - grabX - left) / currentZoom() : 0
    const at = listPoint(row, pointerX, pointerY)
    row.style.transform = `translate(${dx}px, ${dy}px)`
    if (copy) copy.style.transform = `translate(${(pointerX - startX) / currentZoom()}px, ${(pointerY - startY) / currentZoom()}px)`
    const last = rows[rows.length - 1]
    // Over the buttons: only one that takes it takes it out of the Queue
    const button = overButtons ? buttonAt(pointerX, pointerY) : null
    const target = button && buttonTakes(button) ? button : null
    opening.at(button)
    out = overButtons ? !!target : (!onTop && at.y > last.offsetTop + last.offsetHeight) || underTop
    row.classList.toggle('leaving', out)
    copy?.firstElementChild!.classList.toggle('leaving', out)
    for (const el of buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? []) el.classList.toggle('no-drop', !buttonTakes(el))
    const hint = onTop && !out && !overButtons ? list!.querySelector<HTMLElement>('.video-queue-drop') : null
    list!.querySelector('.video-queue-drop')?.classList.toggle('drop-into', !!hint && inside(hint, at))
    setOver(target)
    if (overButtons) place = index // not on one that takes it: back to its place
    else if (onTop) place = queuePlace(others, at, list!)
    else if (grid) place = tileBefore(others, at)
    else {
      // Its leading edge passing another row's middle swaps them
      const edge = row.offsetTop + dy + (dy > 0 ? row.offsetHeight : 0)
      place = others.findIndex((el) => edge < el.offsetTop + el.offsetHeight / 2)
    }
    if (place === -1) place = others.length
    // Each of the others to its place in the new order (out: they close up behind it)
    others.forEach((el, k) => {
      const now = k < index ? k : k + 1
      const next = out || k < place ? k : k + 1
      if (isNext(el)) return void stepDown(el, next > 0)
      slideBy(el, slotOf(rows, now, list!), slotOf(rows, next, list!))
    })
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    onLift?.()
    row.classList.add('lifted')
    list!.classList.add('dragging', 'reordering')
    buttons?.classList.add('dragging')
    if (split) liftCopy()
    tick()
  }

  // The Queue in its own box (on a side or on top): a copy of the row, fixed over everything, follows
  // the mouse; the row itself stays hidden where it's moved to, so the others make room as before
  function liftCopy() {
    const zoom = currentZoom()
    const box = row.getBoundingClientRect()
    const holder = document.createElement('ul')
    holder.className = `video-list video-cards video-queue-column video-top-copy${onTop ? ' from-top' : ''}`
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
    for (const el of rows) stepDown(el, false)
    list!.querySelector('.video-queue-drop')?.classList.remove('drop-into')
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
      for (const el of rows) el.style.transform = ''
      requestAnimationFrame(() => list!.classList.remove('settling', 'reordering'))
      return
    }
    // Not moved: the others slide back (CSS), and so does it. Its end is taken off, or it would
    // hold the row still next time.
    for (const el of others) el.style.transform = ''
    row.style.transform = ''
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

// The row follows the mouse, over the folder buttons and the Queue too. from = the folder it's in (null: none). queue: it can go into the Queue
// too (dragVideo): over its videos they open a gap where it would go; over the bar's strip,
// that lights up like a folder (it goes at the end). queue.place puts it there (before / after: the
// Queue's videos around the gap). many: several picked go with it (dragPicked): takes = how many a
// place takes (a lit one says "+3"), along = the other picked rows, faint meanwhile.
function dragToFolder(event: ReactPointerEvent<HTMLElement>, { from, accepts, move: moveTo, queue, many, onLift }: {
  from: string | null
  accepts: (row: HTMLElement) => boolean
  move: (folderId: string | null) => Promise<void>
  queue?: { leaves: boolean; place: (before: string | null, after: string | null) => void }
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
  if (!list || !page || (!queue && ![...(buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? [])].some(buttonTakes))) return

  // The Queue (its own list): its gap opens there
  const queueList = queue ? page.querySelector<HTMLElement>(`.${QUEUE_COLUMN}`) : null
  const across = !!queueList && queueList !== list
  const onTop = !!queueList?.classList.contains(QUEUE_TOP) // over it: above its bottom edge
  const scrollQueue = onTop ? waitingEdgeScroll() : edgeScroll
  const gapList: HTMLElement = (across && queueList) || list
  const lists = across ? [list, gapList] : [list]
  const grid = isGrid(list)
  const gapGrid = isGrid(gapList)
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
  let gapAt = -1 // the list's row the gap opens before (-1: none)

  // Where it would go in the Queue (its row data-queue-head, its videos data-queue-group), measured
  // in the list's own pixels: the Queue's row itself when folded, else before the video
  // whose middle is under the mouse (over the Queue's row: first; a little under the last: last).
  // Across (the mouse over the Queue's box): anywhere in it, measured from the
  // Queue's row; on its "Drag a video here": at the end.
  function queueSpot(point: { x: number; y: number }): QueueSpot | null {
    const head = gapList.querySelector<HTMLElement>('[data-queue-head]')
    if (!queue || !head) return null
    const mouse = across ? listPoint(head, pointerX, pointerY) : point
    const at = mouse.y
    const rows = [...gapList.querySelectorAll<HTMLElement>('[data-queue-group]')]
    const last = rows[rows.length - 1]
    const hint = gapList.querySelector<HTMLElement>('.video-queue-drop')
    if (across && hint && (!last || inside(hint, mouse))) return { head: hint }
    if (head.classList.contains('folded') || !last) return across || (at >= head.offsetTop && at < head.offsetTop + head.offsetHeight) ? { head } : null
    if (!across && (at < head.offsetTop || at > last.offsetTop + last.offsetHeight + head.offsetHeight / 2)) return null
    // Grid: before the tile it's over, in reading order
    const place = onTop ? queuePlace(rows, mouse, gapList) : gapGrid ? tileBefore(rows, mouse) : rows.findIndex((el) => at < el.offsetTop + el.offsetHeight / 2)
    return { rows, place: place === -1 ? rows.length : place }
  }

  // The gap: the rows from there move down by its height, down to its own place when it leaves it
  // (they close up behind it), all of them when it stays (a copy joins the Queue). Across, the
  // Queue's rows from there all move down, and when it leaves its place, the rows under it in the
  // list close up (not tiles: they would have to change lines, so its place stays empty).
  function openGap(next: QueueSpot | null) {
    const items = [...gapList.children] as HTMLElement[]
    const at = !next || 'head' in next ? -1 : next.place < next.rows.length ? items.indexOf(next.rows[next.place]) : items.indexOf(next.rows[next.rows.length - 1]) + 1
    if (at === gapAt) return
    gapAt = at
    const own = items.indexOf(row) // -1: across
    if (gapGrid) return gridGap(items, next && 'rows' in next ? next : null)
    // Across: as tall as the Queue's rows, smaller than the list's
    const size = (across && gapList.querySelector<HTMLElement>('[data-queue-group]')?.offsetHeight) || row.offsetHeight
    items.forEach((el, k) => {
      if (el === row) return
      const by = at >= 0 && k >= at && (!queue!.leaves || own < 0 || k < own)
      el.style.transform = by ? `translateY(${size}px)` : ''
    })
    if (!across || !queue!.leaves || grid) return
    const mine = [...list!.children] as HTMLElement[]
    const from = mine.indexOf(row)
    mine.forEach((el, k) => k > from && (el.style.transform = at >= 0 ? `translateY(${-row.offsetHeight}px)` : ''))
  }

  // Grid: the Queue's tiles from there move one place on (the last may start a new line: then
  // everything under the Queue moves down a line). Its own place stays empty while it's lifted.
  function gridGap(items: HTMLElement[], next: { rows: HTMLElement[]; place: number } | null) {
    for (const el of items) {
      stepDown(el, false)
      if (el !== row) el.style.transform = ''
    }
    if (!next) return
    const { rows, place } = next
    if (onTop && !place && isNext(rows[0])) stepDown(rows[0], true)
    rows.forEach((el, j) => j >= place && !(onTop && isNext(el)) && slideBy(el, slotOf(rows, j, gapList), slotOf(rows, j + 1, gapList)))
    const last = rows[rows.length - 1]
    const end = slotOf(rows, rows.length, gapList)
    if (onTop || end.y === last.offsetTop) return
    const down = end.y - last.offsetTop
    for (const el of items.slice(items.indexOf(last) + 1)) if (el !== row) el.style.transform = `translateY(${down}px)`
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
    const strip = queue ? page!.querySelector<HTMLElement>('.video-queue-strip') : null
    const onStrip = !!strip && pointerY < strip.getBoundingClientRect().bottom
    // The buttons are pinned over what scrolls under them. Across: over the Queue's box, above them.
    const overButtons = !onStrip && onButtons(buttons, pointerY)
    // New beside it (dragged from there, or over it): not over the Queue
    const queueBox = across ? queueList!.getBoundingClientRect() : null
    const newBox = page!.querySelector(`.${NEW_BOX}`)?.getBoundingClientRect()
    const overNew = !!queueBox && !!newBox && newBox.top < queueBox.bottom && pointerX >= queueBox.right
    const overQueue = !!queueBox && !overNew && !onStrip && !overButtons && pointerY < queueBox.bottom
    if (overQueue) scrollQueue(queueList!, pointerY)
    else if (!onStrip && !overButtons) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? strip?.getBoundingClientRect().bottom)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    const at = listPoint(row, pointerX, pointerY)
    const dx = grid || across || buttons ? (pointerX - grabX - left) / currentZoom() : 0
    row.style.transform = `translate(${dx}px, ${(pointerY - grab - top) / currentZoom()}px)`
    placeBadge(overButtons)
    // The buttons that can't take it fade (again each time: opening a folder draws them again)
    for (const el of buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? []) el.classList.toggle('no-drop', !buttonTakes(el))
    const button = overButtons ? buttonAt(pointerX, pointerY) : null
    opening.at(button)
    spot = onStrip ? { head: strip! } : overButtons || (across && !overQueue) ? null : queueSpot(at)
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
    if (queue) flushSync(() => changed({ lifted: true }))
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
      if (queue) changed({ lifted: false })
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
        if ('head' in into) queue!.place(null, null)
        else queue!.place(id(into.rows[into.place]), id(into.rows[into.place - 1]))
        changed({ lifted: false, dropped: true })
      })
      if (many) for (const el of many.along) el.classList.remove('along')
      for (const el of lists) {
        el.classList.add('settling')
        for (const item of el.children) {
          stepDown(item as HTMLElement, false)
          ;(item as HTMLElement).style.transform = ''
        }
      }
      requestAnimationFrame(() => lists.forEach((el) => el.classList.remove('settling', 'reordering')))
      return
    }
    openGap(null)
    if (queue) changed({ lifted: false })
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
