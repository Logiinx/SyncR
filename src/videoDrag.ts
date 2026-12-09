import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { animationsOn, play, TIMING } from './animations'
import { currentZoom } from './appearance'
import { addedFirst, channelKey, type FeedVideo } from './video'
import { moveToFolder } from './videoFolders'
import { changePlaylist } from './videoPlaylists'
import { leaveQueue, placeInQueue } from './videoQueue'

const OPEN_AFTER_MS = 600 // over a folded row this long: it opens, to reach what's inside
const EDGE = 30 // px from the page's top or bottom edge where it scrolls
const SCROLL_STEP = 8 // px per frame

// The grid (VideoView's grid / list switch): a tile follows the mouse sideways too, and the others
// move by places in reading order (left to right, then down), from line to line when needed.
// The Queue on top (VideoView's queueTop) is one too: its cards side by side.
const QUEUE_TOP = 'video-queue-top'
const isGrid = (list: HTMLElement) => list.classList.contains('grid') || list.classList.contains(QUEUE_TOP)

// Which of the columns side by side (the column of names, the list, the Queue: on either side, in
// any order, Settings → Video) the mouse is over sideways: the one it's in, or the nearer one when
// it's in a gap (past the gap's middle). Missing ones are skipped. The Queue on top isn't one of
// them: it's over the list (onQueueTop).
type Part = 'side' | 'list' | 'queue'
function partAt(x: number, parts: [Part, HTMLElement | null | undefined][]): Part | null {
  let best: Part | null = null
  let bestGap = Infinity
  for (const [part, el] of parts) {
    if (!el) continue
    const { left, right } = el.getBoundingClientRect()
    const gap = x < left ? left - x : x > right ? x - right : 0
    if (gap < bestGap) [best, bestGap] = [part, gap]
  }
  return best
}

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

// While a video that can join the Queue is lifted, VideoView turns its bar into a strip to drop
// it on (the Queue's end). drops counts drops into and out of the Queue: the list then skips its
// adding and removing animations (the rows are already where they go).
let lifted = false
let drops = 0
const listeners = new Set<() => void>()
function changed(next: { lifted?: boolean; dropped?: boolean }) {
  lifted = next.lifted ?? lifted
  if (next.dropped) drops++
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useVideoLifted = () => useSyncExternalStore(subscribe, () => lifted)
export const useQueueDrops = () => useSyncExternalStore(subscribe, () => drops)

// Press and drag a video row onto a folder (rows with data-drop-channel, see FoldRow in
// VideoView.tsx), or onto its channel's row to take it out of its folder. toQueue: it can also go
// into the Queue (one the Queue would show, not in it yet); leaves: it then leaves its place (a
// loose To watch video). A playlist's video (episode) only goes into the Queue.
export function dragVideo(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { open, toQueue, episode }: {
  open: (id: string) => void
  toQueue?: { leaves: boolean }
  episode?: boolean
}) {
  dragToFolder(event, {
    from: video.folderId,
    accepts: folderRowFor(video, episode),
    move: (folderId) => moveToFolder(video.id, folderId),
    open,
    queue: toQueue && { id: video.id, leaves: toQueue.leaves },
  })
}

// The folder rows a video can be dropped on: your own folders, and this video's channel with its
// sub-folders. A playlist's video: none.
// The column's Single videos line (data-drop-except): not a video whose channel has its own line.
// A song (Music) only out of its folder: your folders don't take it (Music's own are in its menu).
const folderRowFor = (video: FeedVideo, episode?: boolean) => (el: HTMLElement) =>
  !episode && (!video.music || !el.dataset.dropFolder) && (!el.dataset.dropChannel || el.dataset.dropChannel === channelKey(video)) &&
  !el.dataset.dropExcept?.split('|').includes(channelKey(video))

// A playlist's row: only into your own folders. Out of one is by right-click (the main list isn't a
// drop place, like for videos without By channel).
export function dragPlaylist(event: ReactPointerEvent<HTMLElement>, playlistId: string, from: string | null, open: (id: string) => void) {
  dragToFolder(event, {
    from,
    accepts: (el) => el.dataset.dropChannel === '' && !!el.dataset.dropFolder,
    move: (folderId) => changePlaylist(playlistId, { folderId }),
    open,
  })
}

// The Queue on the right (VideoView's queueRight): a list of its own beside the list, pinned, with
// its own scrollbar
const QUEUE_COLUMN = 'video-queue-column'

// Scrolls a box when the mouse is near its top or bottom edge (top: from there)
function edgeScroll(box: HTMLElement, pointerY: number, top = box.getBoundingClientRect().top) {
  const { bottom } = box.getBoundingClientRect()
  if (pointerY < top + EDGE) box.scrollTop -= SCROLL_STEP
  else if (pointerY > bottom - EDGE) box.scrollTop += SCROLL_STEP
}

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
// With the mouse under the Queue's last row it leaves the Queue: dimmed, the others close up.
// On a side, the Queue's own column scrolls, and the mouse out of it sideways also takes it out; on
// top, the mouse under its box. Its own box would cut off a row leaving it: a copy follows the mouse.
// Out over a folder row it can go to (as dragVideo's), it goes into that folder too (user, 2026-11-30);
// back loose, an added video shows first among them, as if added now (addedFirst).
export function dragInQueue(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { open, episode }: {
  open: (id: string) => void
  episode?: boolean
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
  let openTimer = 0
  const accepts = folderRowFor(video, episode)
  // The Queue on the right: the folders are in the list beside it
  const folderList = split ? page.querySelector<HTMLElement>(`.video-list:not(.${QUEUE_COLUMN})`) : list
  const folderOf = (el: HTMLElement) => el.dataset.dropFolder || null
  // To watch's column of names: over it, it leaves the Queue, into the line's folder (as dragToFolder)
  const side = page.querySelector<HTMLElement>('.video-toc .video-toc-side')
  const lineTakes = (el: HTMLElement) => el.dataset.dropChannel !== undefined && accepts(el) && folderOf(el) !== video.folderId

  // As dragToFolder's: lit when it would change the video's folder, a folded one opens after a while
  function setOver(el: HTMLElement | null) {
    if (el !== over) {
      over?.classList.remove('drop-into')
      window.clearTimeout(openTimer)
      over = el
      if (el?.classList.contains('folded')) openTimer = window.setTimeout(() => open(el.dataset.open!), OPEN_AFTER_MS)
    }
    over?.classList.toggle('drop-into', !!over && folderOf(over) !== video.folderId)
  }

  // Each frame, as the page can scroll under a mouse that doesn't move. Places are measured in the
  // list's own pixels (offsetTop: no scroll, no transforms), the mouse in the screen's (zoom).
  function tick() {
    if (!row.isConnected) return end()
    const { left: listLeft, right: listRight, bottom: listBottom } = list!.getBoundingClientRect()
    const underTop = onTop && pointerY > listBottom
    if (underTop) edgeScroll(page!, pointerY, listBottom)
    else if (split) scrollQueue(list!, pointerY)
    else edgeScroll(page!, pointerY)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    const dy = (pointerY - grab - top) / currentZoom()
    const dx = grid || side ? (pointerX - grabX - left) / currentZoom() : 0
    const at = listPoint(row, pointerX, pointerY)
    row.style.transform = `translate(${dx}px, ${dy}px)`
    if (copy) copy.style.transform = `translate(${(pointerX - startX) / currentZoom()}px, ${(pointerY - startY) / currentZoom()}px)`
    const last = rows[rows.length - 1]
    // Over the column: past the middle of the gap between it and the list. Only a line that takes it
    // takes it out of the Queue; elsewhere on the column nothing happens.
    const sideBox = side?.getBoundingClientRect()
    const overSide = !!sideBox && partAt(pointerX, [['side', side], ['list', folderList ?? list], ['queue', split ? list : null]]) === 'side'
    const line = sideBox && overSide ? document.elementFromPoint(sideBox.left + sideBox.width / 2, pointerY)?.closest<HTMLElement>('.video-toc-line') : null
    const sideTarget = line && lineTakes(line) ? line : null
    out = overSide ? !!sideTarget : at.y > last.offsetTop + last.offsetHeight || underTop || (split && (pointerX < listLeft || pointerX > listRight))
    row.classList.toggle('leaving', out)
    copy?.firstElementChild!.classList.toggle('leaving', out)
    for (const el of side?.querySelectorAll<HTMLElement>('.video-toc-line') ?? []) el.classList.toggle('no-drop', !lineTakes(el))
    if (overSide) setOver(sideTarget)
    else {
      // The row under the mouse, measured at the list's middle (the lifted row lets the mouse through)
      const box = out && folderList?.getBoundingClientRect()
      const under = box ? document.elementFromPoint(box.left + box.width / 2, pointerY)?.closest<HTMLElement>('[data-drop-channel]') : null
      setOver(under && accepts(under) ? under : null)
    }
    if (grid) place = tileBefore(others, at)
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
      slideBy(el, slotOf(rows, now, list!), slotOf(rows, next, list!))
    })
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    row.classList.add('lifted')
    list!.classList.add('dragging', 'reordering')
    side?.classList.add('dragging')
    if (split) liftCopy()
    tick()
  }

  // The Queue in its own box (on a side or on top): a copy of the row, fixed over everything, follows
  // the mouse; the row itself stays hidden where it's moved to, so the others make room as before
  function liftCopy() {
    const zoom = currentZoom()
    const box = row.getBoundingClientRect()
    const holder = document.createElement('ul')
    holder.className = `video-list video-queue-column video-top-copy${onTop ? ' from-top' : ''}`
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
    window.clearTimeout(openTimer)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    if (!started) return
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
    side?.classList.remove('dragging')
    for (const line of side?.querySelectorAll('.video-toc-line') ?? []) line.classList.remove('no-drop')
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
        if (folderId !== video.folderId) void moveToFolder(video.id, folderId)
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

// The row only moves up and down, like the Board's cards, and goes by the mouse's height, so leaving
// the list sideways is fine (a grid's tile follows the mouse sideways too: isGrid). from = the folder it's in (null: none). queue: it can go into the Queue
// too (dragVideo): over its videos they open a gap where it would go; over its folded row or the
// bar's strip, that lights up like a folder (it goes at the end).
function dragToFolder(event: ReactPointerEvent<HTMLElement>, { from, accepts, move: moveTo, open, queue }: {
  from: string | null
  accepts: (row: HTMLElement) => boolean
  move: (folderId: string | null) => Promise<void>
  open: (id: string) => void
  queue?: { id: string; leaves: boolean }
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || (event.target as HTMLElement).closest('.video-row-action')) return
  const row = event.currentTarget
  const list = row.closest<HTMLElement>('.video-list')
  const page = row.closest<HTMLElement>('.page')
  const folderOf = (el: HTMLElement) => el.dataset.dropFolder || null
  const changesPlace = (el: HTMLElement) => el.dataset.queueHead !== undefined || folderOf(el) !== from
  // To watch's column of names (VideoView's tocParts): its lines are places to drop too. A line
  // takes it when it changes its place (the Queue's: when it can join the Queue); lines without a
  // drop (other channels, playlists): never.
  const side = list?.closest('.video-toc')?.querySelector<HTMLElement>('.video-toc-side') ?? null
  const sideLines = side ? [...side.querySelectorAll<HTMLElement>('.video-toc-line')] : []
  const lineTakes = (el: HTMLElement) => el.dataset.queueHead !== undefined ? !!queue : el.dataset.dropChannel !== undefined && accepts(el) && changesPlace(el)
  // No row it can go to on screen (or one channel chosen), and not for the Queue: nowhere to go
  if (!list || !page || (!queue && ![...list.querySelectorAll<HTMLElement>('[data-drop-channel]')].some(accepts) && !sideLines.some(lineTakes))) return

  // The Queue on the right (its own list, never a grid): its gap opens there, and the row follows the
  // mouse sideways to reach it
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
  let openTimer = 0
  let over: HTMLElement | null = null
  let spot: QueueSpot | null = null
  let gapAt = -1 // the list's row the gap opens before (-1: none)

  // Where it would go in the Queue (its row data-queue-head, its videos data-queue-group), measured
  // in the list's own pixels: the Queue's row itself when folded, else before the video
  // whose middle is under the mouse (over the Queue's row: first; a little under the last: last).
  // Across (the mouse over the Queue's column, or its box on top): anywhere in it, measured from the
  // Queue's row.
  function queueSpot(point: { x: number; y: number }): QueueSpot | null {
    const head = gapList.querySelector<HTMLElement>('[data-queue-head]')
    if (!queue || !head) return null
    const mouse = across ? listPoint(head, pointerX, pointerY) : point
    const at = mouse.y
    const rows = [...gapList.querySelectorAll<HTMLElement>('[data-queue-group]')]
    const last = rows[rows.length - 1]
    if (head.classList.contains('folded') || !last) return across || (at >= head.offsetTop && at < head.offsetTop + head.offsetHeight) ? { head } : null
    if (!across && (at < head.offsetTop || at > last.offsetTop + last.offsetHeight + head.offsetHeight / 2)) return null
    // Grid: before the tile it's over, in reading order
    const place = gapGrid ? tileBefore(rows, mouse) : rows.findIndex((el) => at < el.offsetTop + el.offsetHeight / 2)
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
    for (const el of items) if (el !== row) el.style.transform = ''
    if (!next) return
    const { rows, place } = next
    rows.forEach((el, j) => j >= place && slideBy(el, slotOf(rows, j, gapList), slotOf(rows, j + 1, gapList)))
    const last = rows[rows.length - 1]
    const end = slotOf(rows, rows.length, gapList)
    if (end.y === last.offsetTop) return
    const down = end.y - last.offsetTop
    for (const el of items.slice(items.indexOf(last) + 1)) if (el !== row) el.style.transform = `translateY(${down}px)`
  }

  function setOver(el: HTMLElement | null) {
    if (el !== over) {
      over?.classList.remove('drop-into')
      window.clearTimeout(openTimer)
      over = el
      if (el?.classList.contains('folded')) openTimer = window.setTimeout(() => open(el.dataset.open!), OPEN_AFTER_MS)
    }
    // Again each time: opening rewrites the row's classes
    over?.classList.toggle('drop-into', changesPlace(over))
  }

  // Each frame, as the page can scroll and rows can open under a mouse that doesn't move
  function tick() {
    if (!row.isConnected) return end()
    // The bar's strip (VideoView) takes it to the Queue's end: no scrolling over it, the page
    // scrolls up just under it instead
    const strip = queue ? page!.querySelector<HTMLElement>('.video-queue-strip') : null
    const onStrip = !!strip && pointerY < strip.getBoundingClientRect().bottom
    // Across: over the Queue's column, or over the column of names, once past the middle of the gap
    // next to it (partAt); it scrolls that column instead of the page
    // On top: over the list's side and above the Queue's bottom edge; the page scrolls just under it
    const queueBottom = onTop ? queueList!.getBoundingClientRect().bottom : 0
    const part = onStrip ? null : partAt(pointerX, [['side', side], ['list', list], ['queue', across && !onTop ? queueList : null]])
    const overQueue = across && (onTop ? part === 'list' && pointerY < queueBottom : part === 'queue')
    const overSide = !!side && part === 'side'
    if (overQueue) scrollQueue(queueList!, pointerY)
    else if (overSide) edgeScroll(side, pointerY)
    else if (!onStrip) edgeScroll(page!, pointerY, onTop ? queueBottom : strip ? strip.getBoundingClientRect().bottom : undefined)
    row.style.transform = ''
    const { top, left } = row.getBoundingClientRect()
    const at = listPoint(row, pointerX, pointerY)
    const dx = grid || across || side ? (pointerX - grabX - left) / currentZoom() : 0
    row.style.transform = `translate(${dx}px, ${(pointerY - grab - top) / currentZoom()}px)`
    // The lines that can't take it fade (again each time: the lit line's classes get rewritten)
    for (const line of side?.querySelectorAll<HTMLElement>('.video-toc-line') ?? []) line.classList.toggle('no-drop', !lineTakes(line))
    if (overSide) {
      const box = side.getBoundingClientRect()
      const line = document.elementFromPoint(box.left + box.width / 2, pointerY)?.closest<HTMLElement>('.video-toc-line')
      const takes = !!line && lineTakes(line)
      spot = takes && line.dataset.queueHead !== undefined ? { head: line } : null
      openGap(null)
      setOver(takes ? line : null)
    } else if ((spot = onStrip ? { head: strip } : across && !overQueue ? null : queueSpot(at))) {
      openGap(spot)
      setOver('head' in spot ? spot.head : null)
    } else {
      openGap(null)
      const { left, width } = list!.getBoundingClientRect()
      const under = document.elementFromPoint(left + width / 2, pointerY)?.closest<HTMLElement>('[data-drop-channel]')
      setOver(under && accepts(under) ? under : null)
    }
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    row.classList.add('lifted')
    for (const el of lists) el.classList.add('dragging', 'reordering')
    side?.classList.add('dragging')
    // The bar's strip shows at once, to be measured
    if (queue) flushSync(() => changed({ lifted: true }))
    tick()
  }
  const onKey = (e: KeyboardEvent) => e.key === 'Escape' && end()

  function end(e?: Event) {
    cancelAnimationFrame(frame)
    window.clearTimeout(openTimer)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    if (!started) return
    // The click that ends a drag mustn't also open the video
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const from = row.style.transform
    const target = over
    const into = e?.type === 'pointerup' ? spot : null
    setOver(null)
    row.classList.remove('lifted')
    for (const el of lists) el.classList.remove('dragging')
    side?.classList.remove('dragging')
    for (const line of side?.querySelectorAll('.video-toc-line') ?? []) line.classList.remove('no-drop')
    row.style.transform = ''
    if (into) {
      // Drawn in the Queue at once, then the gap goes without sliding (already in place)
      const id = (el: HTMLElement | undefined) => el?.dataset.queueId ?? null
      flushSync(() => {
        if ('head' in into) placeInQueue(queue!.id, null, null)
        else placeInQueue(queue!.id, id(into.rows[into.place]), id(into.rows[into.place - 1]))
        changed({ lifted: false, dropped: true })
      })
      for (const el of lists) {
        el.classList.add('settling')
        for (const item of el.children) (item as HTMLElement).style.transform = ''
      }
      requestAnimationFrame(() => lists.forEach((el) => el.classList.remove('settling', 'reordering')))
      return
    }
    openGap(null)
    if (queue) changed({ lifted: false })
    window.setTimeout(() => lists.forEach((el) => el.classList.remove('reordering')), 200)
    if (e?.type === 'pointerup' && target && changesPlace(target)) void moveTo(folderOf(target))
    else if (animationsOn()) {
      // Not moved: it slides back. Its end is taken off, or it would hold the row still next time.
      const back = play(row, [{ transform: from }, { transform: 'none' }], TIMING.closeSmall)
      if (back) back.onfinish = () => back.cancel()
    }
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}

type QueueSpot = { head: HTMLElement } | { rows: HTMLElement[]; place: number }

// The Rewatch list's parts (user, 2026-11-28, mockup video-section-order.html): a section's header, or
// a folder or playlist at the top (data-top), pressed and dragged to another place among the others.
// Its whole part (header and what's under it, up to the next data-top) stays as a faint copy, a copy
// of the header follows the mouse, a blue line shows where it lands. order: the whole order (with
// what's hidden), saved with it moved. into: a playlist can also go into a folder, dropped onto its
// row (a header at the top: on its middle half, else the line). group: a level inside a block (the
// Rewatch list's folders and playlists, step 3: data-top-group), each part its head and the rows
// deeper than it (data-depth), so the loose videos after them stay where they are.
export function dragTop(event: ReactPointerEvent<HTMLElement>, key: string, order: string[], { save, group, into }: {
  save: (next: string[]) => Promise<void>
  group?: string
  into?: {
    from: string | null
    move: (folderId: string) => Promise<void>
    open: (id: string) => void
  }
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || (event.target as HTMLElement).closest('.video-row-action')) return
  const row = event.currentTarget
  const page = row.closest<HTMLElement>('.page')
  if (!page) return
  const isHead = (el: HTMLElement) => el.dataset.top !== undefined && el.dataset.topGroup === group
  const heads = [...page.querySelectorAll<HTMLElement>('[data-top]')].filter(isHead)
  const own = heads.indexOf(row)
  const lists = [...new Set(heads.map((el) => el.parentElement as HTMLElement))]
  const split = lists.length > 1
  const startX = event.clientX
  const startY = event.clientY
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let openTimer = 0
  let over: HTMLElement | null = null
  // Where it lands: the head it goes before (heads.length: after them all) and at which level; none:
  // nowhere new
  let place: { at: number; level: string | undefined; end: boolean } | null = null
  let copy: HTMLElement | null = null
  let line: HTMLElement | null = null

  // A part's rows: its head, then the rows after it up to the next head of the top level (in a
  // group: while deeper)
  const topHead = (el: HTMLElement) => el.dataset.top !== undefined && el.dataset.topGroup === undefined
  function partOf(head: HTMLElement) {
    const inPart = (el: HTMLElement) => (head.dataset.topGroup === undefined ? !topHead(el) : el.dataset.depth !== undefined)
    const rows = [head]
    for (let el = head.nextElementSibling as HTMLElement | null; el && inPart(el); el = el.nextElementSibling as HTMLElement | null) rows.push(el)
    return rows
  }
  const ghost = partOf(row)

  // The places between the parts in the list under the mouse, and the nearest (side by side: the
  // Queue's column holds before and after the Queue). The level ends after its last part. Screen pixels.
  function nearestPlace() {
    const distance = (el: HTMLElement) => {
      const { left, right } = el.getBoundingClientRect()
      return pointerX < left ? left - pointerX : pointerX > right ? pointerX - right : 0
    }
    const list = lists.reduce((best, el) => (distance(el) < distance(best) ? el : best), lists[0])
    const inList = heads.filter((el) => el.parentElement === list)
    if (!inList.length) return null
    const spots = inList.map((head) => {
      const prev = head.previousElementSibling as HTMLElement | null
      const top = head.getBoundingClientRect().top
      return { at: heads.indexOf(head), level: head.dataset.topGroup, end: false, y: prev ? (prev.getBoundingClientRect().bottom + top) / 2 : top - 3 * currentZoom() }
    })
    const last = inList[inList.length - 1]
    spots.push({ at: heads.indexOf(last) + 1, level: group, end: true, y: partOf(last).pop()!.getBoundingClientRect().bottom + 2 * currentZoom() })
    const spot = spots.reduce((best, s) => (Math.abs(s.y - pointerY) < Math.abs(best.y - pointerY) ? s : best))
    return { ...spot, list }
  }

  const accepts = (el: HTMLElement) => !!into && el.dataset.dropChannel === '' && !!el.dataset.dropFolder && el.dataset.dropFolder !== into.from && !ghost.includes(el)

  // A playlist over a folder's row: into it (a head at the top: only on its middle half)
  function folderUnder() {
    const under = document.elementFromPoint(pointerX, pointerY)?.closest<HTMLElement>('[data-drop-channel]')
    if (!under || !accepts(under)) return null
    if (under.dataset.top === undefined) return under
    const { top, height } = under.getBoundingClientRect()
    return pointerY > top + height / 4 && pointerY < top + (height * 3) / 4 ? under : null
  }

  function setOver(el: HTMLElement | null) {
    if (el !== over) {
      over?.classList.remove('drop-into')
      window.clearTimeout(openTimer)
      over = el
      if (el?.classList.contains('folded')) openTimer = window.setTimeout(() => into?.open(el.dataset.open!), OPEN_AFTER_MS)
    }
    // Again each time: opening rewrites the row's classes
    over?.classList.add('drop-into')
  }

  function tick() {
    if (!row.isConnected) return end()
    edgeScroll(page!, pointerY)
    const zoom = currentZoom()
    // Side by side it follows the mouse sideways too, to reach the other column
    const dx = split ? (pointerX - startX) / zoom : 0
    copy!.style.transform = `translate(${dx}px, ${(pointerY - startY) / zoom}px)`
    const folder = folderUnder()
    setOver(folder)
    const spot = folder ? null : nearestPlace()
    // Its own place (before or just after itself, at its own level) changes nothing: no line
    const same = spot && spot.level === row.dataset.topGroup && (spot.at === own || spot.at === own + 1)
    place = spot && !same ? spot : null
    line!.hidden = !place
    if (spot && place) {
      const { left, width } = spot.list.getBoundingClientRect()
      line!.style.left = `${left / zoom + 6}px`
      line!.style.width = `${width / zoom - 12}px`
      line!.style.top = `${spot.y / zoom - 1}px`
    }
    frame = requestAnimationFrame(tick)
  }

  // The copy in a list of its own, so the list's looks apply; fixed, so it stays under the mouse as
  // the page scrolls
  function lift() {
    const zoom = currentZoom()
    const box = row.getBoundingClientRect()
    const holder = document.createElement('ul')
    holder.className = `${(row.parentElement as HTMLElement).className} video-top-copy`
    Object.assign(holder.style, { left: `${box.left / zoom}px`, top: `${box.top / zoom}px`, width: `${box.width / zoom}px` })
    const li = row.cloneNode(true) as HTMLElement
    li.classList.remove('drop-into')
    li.classList.add('lifted')
    holder.append(li)
    copy = holder
    line = document.createElement('div')
    line.className = 'video-drop-line'
    line.hidden = true
    page!.append(holder, line)
    for (const el of ghost) el.classList.add('ghost')
    for (const el of lists) el.classList.add('dragging')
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
  // The browser's own dragging (selected text, a folder's picture) would cancel this one
  const noNativeDrag = (e: DragEvent) => e.preventDefault()

  function end(e?: Event) {
    cancelAnimationFrame(frame)
    window.clearTimeout(openTimer)
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('dragstart', noNativeDrag, true)
    if (!started) return
    // The click that ends a drag mustn't also open or fold it
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const dropped = e?.type === 'pointerup'
    const target = dropped ? over : null
    setOver(null)
    if (dropped && !target && place) {
      // In the whole order: before the head it lands before, or just after its level's last one
      const before = place.end ? undefined : heads[place.at].dataset.top
      const after = heads[place.at - 1]?.dataset.top
      const next = order.filter((k) => k !== key)
      const at = before !== undefined ? next.indexOf(before) : next.indexOf(after!) + 1
      next.splice(at < 0 ? next.length : at, 0, key)
      // Drawn in the new order at once; the list skips its animations (moved, not added)
      flushSync(() => {
        void save(next)
        changed({ dropped: true })
      })
    }
    copy?.remove()
    line?.remove()
    for (const el of ghost) el.classList.remove('ghost')
    for (const el of lists) el.classList.remove('dragging')
    if (target) void into!.move(target.dataset.dropFolder!)
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
  window.addEventListener('dragstart', noNativeDrag, true)
}

// To watch's column of names (VideoView's tocParts, step 3b, user 2026-12-08): a folder or playlist
// line (data-reorder) pressed and dragged up or down among the others. It stays faint where it was,
// a copy follows the mouse, a blue line shows where it lands; the other lines fade. into: a playlist
// also goes into a folder whose line it's dropped on (the line's middle half; Rewatch's too).
// order: the lines' keys in their order (with those a search hides), saved with this one moved.
export function dragTocLine(event: ReactPointerEvent<HTMLElement>, key: string, order: string[], { save, into }: {
  save: (next: string[]) => Promise<void>
  into?: (folderId: string) => Promise<void>
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse') return
  const line = event.currentTarget
  const side = line.closest<HTMLElement>('.video-toc-side')
  if (!side) return
  const lines = [...side.querySelectorAll<HTMLElement>('.video-toc-line[data-reorder]')]
  const own = lines.indexOf(line)
  const startY = event.clientY
  let pointerY = startY
  let started = false
  let frame = 0
  let over: HTMLElement | null = null
  let place: number | null = null // the line it goes before (lines.length: after the last); none: nowhere new
  let copy: HTMLElement | null = null
  let mark: HTMLElement | null = null

  const takes = (el: HTMLElement) => !!into && el !== line && el.dataset.dropChannel === '' && !!el.dataset.dropFolder
  const fades = (el: HTMLElement) => el !== line && el.dataset.reorder === undefined && !takes(el)

  // A playlist over a folder's line: into it, on its middle half (above or below: a place beside it)
  function folderUnder() {
    const box = side!.getBoundingClientRect()
    const el = document.elementFromPoint(box.left + box.width / 2, pointerY)?.closest<HTMLElement>('.video-toc-line')
    if (!el || !takes(el)) return null
    const { top, height } = el.getBoundingClientRect()
    return pointerY > top + height / 4 && pointerY < top + (height * 3) / 4 ? el : null
  }

  // The places between the lines and after the last, the nearest to the mouse (screen pixels)
  function nearestPlace() {
    const spots = lines.map((el, i) => {
      const top = el.getBoundingClientRect().top
      return { at: i, y: i ? (lines[i - 1].getBoundingClientRect().bottom + top) / 2 : top - currentZoom() }
    })
    spots.push({ at: lines.length, y: lines[lines.length - 1].getBoundingClientRect().bottom + currentZoom() })
    return spots.reduce((best, s) => (Math.abs(s.y - pointerY) < Math.abs(best.y - pointerY) ? s : best))
  }

  function setOver(el: HTMLElement | null) {
    if (el !== over) over?.classList.remove('drop-into')
    over = el
    over?.classList.add('drop-into')
  }

  function tick() {
    if (!line.isConnected) return end()
    edgeScroll(side!, pointerY)
    const zoom = currentZoom()
    copy!.style.transform = `translate(0, ${(pointerY - startY) / zoom}px)`
    const folder = folderUnder()
    setOver(folder)
    // The copy would sit on the folder's line: hidden meanwhile, so its blue shows
    copy!.classList.toggle('into', !!folder)
    const spot = folder ? null : nearestPlace()
    // Its own place (just before or after itself) changes nothing: no line
    place = spot && spot.at !== own && spot.at !== own + 1 ? spot.at : null
    mark!.hidden = place === null
    if (spot && place !== null) {
      const { left, width } = line.getBoundingClientRect()
      mark!.style.left = `${left / zoom + 4}px`
      mark!.style.width = `${width / zoom - 8}px`
      mark!.style.top = `${spot.y / zoom - 1}px`
    }
    frame = requestAnimationFrame(tick)
  }

  // The copy fixed, so it stays under the mouse as the column scrolls
  function lift() {
    const zoom = currentZoom()
    const box = line.getBoundingClientRect()
    copy = line.cloneNode(true) as HTMLElement
    copy.classList.remove('lit', 'drop-into')
    copy.classList.add('video-toc-copy')
    Object.assign(copy.style, { left: `${box.left / zoom}px`, top: `${box.top / zoom}px`, width: `${box.width / zoom}px` })
    mark = document.createElement('div')
    mark.className = 'video-drop-line'
    mark.hidden = true
    // In the page, like dragTop's (the column's fading in could leave it a transform)
    ;(side!.closest('.page') ?? document.body).append(copy, mark)
    line.classList.add('ghost')
    side!.classList.add('dragging')
    for (const el of side!.querySelectorAll<HTMLElement>('.video-toc-line')) el.classList.toggle('no-drop', fades(el))
  }

  const move = (e: PointerEvent) => {
    pointerY = e.clientY
    if (started || Math.abs(e.clientY - startY) < 4) return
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
    // The click that ends a drag mustn't also jump to it
    const swallow = (c: Event) => c.stopPropagation()
    window.addEventListener('click', swallow, { capture: true, once: true })
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    const dropped = e?.type === 'pointerup'
    const target = dropped ? over : null
    setOver(null)
    copy?.remove()
    mark?.remove()
    line.classList.remove('ghost')
    side!.classList.remove('dragging')
    for (const el of side!.querySelectorAll('.video-toc-line')) el.classList.remove('no-drop')
    if (target) void into!(target.dataset.dropFolder!)
    else if (dropped && place !== null) {
      // In the whole order: before the line it lands before, or just after the last one
      const before = lines[place]?.dataset.key
      const after = lines[place - 1]?.dataset.key
      const next = order.filter((k) => k !== key)
      const at = before !== undefined ? next.indexOf(before) : next.indexOf(after!) + 1
      next.splice(at < 0 ? next.length : at, 0, key)
      // Drawn in the new order at once; the list skips its animations (moved, not added)
      flushSync(() => {
        void save(next)
        changed({ dropped: true })
      })
    }
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}
