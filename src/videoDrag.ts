import { useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { animationsOn, coverIn, EASE_CLOSE, EASE_OPEN, fadeCopy, glideFrom, landFrom, placesOf, stopGlides, TIMING } from './animations'
import { currentZoom } from './appearance'
import { ignoreDragClick } from './dragClick'
import { EDGE, edgeScroll } from './edgeScroll'
import { addedFirst, watchAgain, type FeedVideo } from './video'
import { moveToFolder } from './videoFolders'
import { changePlaylist } from './videoPlaylists'
import { flowMoves, shelfSpot } from './videoFlow'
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
  const width = small === 0 ? (list.clientWidth - gap * (perRow - 1)) / perRow : last.width
  const y = newLine ? last.bottom + (parseFloat(style.rowGap) || 0) : last.y
  const height = last.height - ((last.width - width) * 9) / 16 // its picture's, the texts about the same
  return [...slots, { x: newLine ? slots[0].x : last.x + last.width + gap, y, width, height, bottom: newLine ? y + height : last.bottom, big: small < 0 }]
}

// Which place a point is on (half the gap around it too); past the last one: how many there are
const HALF_GAP = 7 // px, .video-queue-top's gap
function slotAt(slots: Slot[], at: { x: number; y: number }, list: HTMLElement) {
  const x = Math.min(at.x, list.clientWidth - 1)
  const place = slots.findIndex((slot) => at.y < slot.bottom + HALF_GAP && x < slot.x + slot.width + HALF_GAP)
  return place < 0 ? slots.length : place
}

// The Queue's cards during a drag: each keeps its columns and the lines their heights, so the places
// don't move while a card changes size. Sizes are real ones, never scaled (blurry text).
function pinCards(list: HTMLElement, cards: HTMLElement[], slots: Slot[]) {
  list.style.gridTemplateRows = getComputedStyle(list).gridTemplateRows
  cards.forEach((el, i) => {
    el.style.gridColumn = slots[i].big ? 'span var(--per-row)' : 'span 3' // i18n-ok, as in index.css
    el.style.width = `${slots[i].width}px`
  })
}

// A card to another place, from its own: it slides there and takes that place's size on the way (index.css)
function toSlot(el: HTMLElement, from: Slot, to: Slot) {
  el.classList.toggle('big', to.big)
  el.style.width = `${to.width}px`
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : ''
}

// Every card as the Queue draws it, at once (settling: no slide)
function resetCards(list: HTMLElement) {
  list.classList.add('settling')
  list.style.gridTemplateRows = ''
  list.querySelectorAll<HTMLElement>('[data-queue-group]').forEach((el, i) => {
    el.style.transform = el.style.width = el.style.gridColumn = ''
    el.classList.toggle('big', i < BIG_CARDS)
    el.classList.remove('pushed-out')
  })
  void list.offsetWidth // drawn without the slide before it's allowed again
  list.classList.remove('settling')
}

// What still moves after a drop (the card gliding, the others going back). A new drag ends it at once:
// it measures the places.
const moves = new Set<() => void>()
function afterMoves(done: () => void) {
  const finish = () => {
    window.clearTimeout(timer)
    moves.delete(finish)
    done()
  }
  const timer = window.setTimeout(finish, TIMING.openSmall + 20)
  moves.add(finish)
}
const finishMoves = () => moves.forEach((finish) => finish())

// The free place in the Queue: a blue outline that slides from place to place (user, 2026-12-26, mockup
// video-drag-motion.html 3B)
function placeOutline(list: HTMLElement) {
  const outline = document.createElement('li')
  outline.className = 'video-free-place'
  outline.ariaHidden = 'true'
  return {
    at(slot: Slot | null) {
      if (!slot) return void outline.classList.remove('shown')
      const shown = outline.classList.contains('shown')
      if (!outline.isConnected) list.append(outline)
      if (!shown) outline.style.transition = 'none'
      Object.assign(outline.style, { transform: `translate(${slot.x}px, ${slot.y}px)`, width: `${slot.width}px`, height: `${slot.bottom - slot.y}px` })
      if (shown) return
      void outline.offsetWidth
      outline.style.transition = ''
      outline.classList.add('shown')
    },
    remove() {
      outline.classList.remove('shown')
      window.setTimeout(() => outline.remove(), TIMING.closeSmall)
    },
  }
}

// The video held: a copy over the page follows the mouse, its row stays hidden in its place. Over a place
// of the Queue it takes that place's size (1B), but for a List row, as wide as the list. It stays under the
// mouse at the same spot of the card, whatever its size. On the folder buttons' lines it's only its picture,
// beside the mouse, as a card would hide them (6A). It lies in the buttons' box: over its background, under
// the buttons (index.css), which stay in sight as it comes near.
const SMALL = 110 // px, the small picture's width
const SMALL_HEADING = 200 // a playlist's heading has no picture: its icon and name
const TO_SMALL_MS = 180 // from its spot under the mouse to beside it
type Held = ReturnType<typeof holdCopy>
function holdCopy(row: HTMLElement, page: HTMLElement, buttons: HTMLElement | null, x: number, y: number) {
  const zoom = currentZoom()
  const box = row.getBoundingClientRect()
  const spot = { x: (x - box.left) / box.width, y: (y - box.top) / box.height }
  const queued = row.dataset.queueGroup !== undefined
  const grid = !queued && !!row.closest('.video-list.grid') && !row.classList.contains('video-group')
  const own = { width: box.width / zoom, big: row.classList.contains('big') }
  const heading = row.classList.contains('video-group')
  const TEXTS = '.video-text, .video-shelf-name' // a video's, a folder's of Rewatch
  const textWidth = row.querySelector<HTMLElement>(TEXTS)?.offsetWidth
  row.classList.add('lifted')
  const card = row.cloneNode(true) as HTMLElement
  // A List row's texts keep their width while it gets small: cut by its edge, not wrapped again
  if (!queued && !grid && !heading) card.querySelector<HTMLElement>(TEXTS)!.style.width = `${textWidth}px`
  card.style.transform = card.style.width = card.style.gridColumn = ''
  const holder = document.createElement('ul')
  holder.append(card)
  // As in its own list, or as a card of the Queue
  const look = (inQueue: boolean) => (holder.className = `video-list video-top-copy${inQueue ? ' video-cards' : grid ? ' grid' : ''}`)
  let small = false
  let width = own.width // when it isn't small
  const setWidth = () => (holder.style.width = `${small ? (heading ? SMALL_HEADING : SMALL) : width}px`)
  function size(slot: Slot | null) {
    const to = slot && (queued || grid) ? slot : own
    look(queued || to !== own)
    card.classList.toggle('big', to.big)
    width = to.width
    setWidth()
  }
  size(null)
  // From under the mouse (0) to beside it (1)
  let beside = 0
  let lastFrame = 0
  // How far it is on its way beside a folder's open list (0 to 1), and that list's place (its last one, closed)
  let aside = 0
  let listBox: DOMRect | null = null
  // Beside the mouse, but under all the lines, so it hides no button; over them near the window's bottom.
  // A folder's list open: beside that one, as high as the mouse.
  // On Rewatch's page (no buttons), only beside the mouse.
  function smallPlace(toX: number, toY: number, passed: number) {
    const width = (heading ? SMALL_HEADING : SMALL) * zoom
    const height = ((heading ? 44 : (SMALL * 9) / 16) + 8) * zoom
    const pageRight = page.getBoundingClientRect().left + page.clientWidth * zoom
    if (!buttons) {
      const under = toY + 18 * zoom
      return { x: Math.min(toX + 14 * zoom, pageRight - width - 8 * zoom), y: under + height > window.innerHeight ? toY - 10 * zoom - height : under }
    }
    const lines = linesOf(buttons)
    const top = Math.max(toY + 18 * zoom, lines.bottom + 6 * zoom)
    const place = {
      x: Math.min(toX + 14 * zoom, pageRight - width - 8 * zoom),
      y: top + height > window.innerHeight ? Math.min(toY - 10 * zoom, lines.top) - height : top,
    }
    const open = buttons.querySelector(LIST)?.getBoundingClientRect()
    if (open) listBox = open
    aside = animationsOn() ? aside + ((open ? 1 : 0) - aside) * (1 - Math.exp(-passed / 60)) : open ? 1 : 0
    if (!listBox || aside < 0.01) return place
    const right = listBox.right + 8 * zoom
    const x = right + width <= pageRight - 8 * zoom ? right : listBox.left - 8 * zoom - width
    const middle = toY - height / 2
    const y = listBox.top >= lines.top ? Math.min(Math.max(middle, lines.bottom + 6 * zoom), window.innerHeight - height) : Math.min(middle, lines.top - height)
    return { x: place.x + (x - place.x) * aside, y: place.y + (y - place.y) * aside }
  }
  ;(buttons ?? page).append(holder)
  row.classList.add('copied')
  return {
    card,
    size,
    setSmall(on: boolean) {
      if (on === small) return
      small = on
      card.classList.toggle('small', on)
      setWidth()
    },
    // Its picture (a heading: its icon), which goes into a folder's button
    picture: () => card.querySelector<HTMLElement>('.video-thumb') ?? card.querySelector<HTMLElement>('.video-row-open > :first-child'),
    box: () => card.getBoundingClientRect(),
    follow(toX: number, toY: number) {
      const now = performance.now()
      const passed = lastFrame ? now - lastFrame : 0
      lastFrame = now
      const step = animationsOn() ? passed / TO_SMALL_MS : 1
      beside = Math.max(0, Math.min(1, beside + (small ? step : -step)))
      const at = card.getBoundingClientRect()
      let left = toX - spot.x * at.width
      let top = toY - spot.y * at.height
      if (beside) {
        const to = smallPlace(toX, toY, passed)
        const part = beside * beside * (3 - 2 * beside) // slow at both ends
        left += (to.x - left) * part
        top += (to.y - top) * part
      } else aside = 0
      holder.style.transform = `translate(${left / zoom}px, ${top / zoom}px)`
      row.classList.add('lifted', 'copied') // drawn again meanwhile (its picks dropping), it would lose them
    },
    remove: () => holder.remove(),
    // Nowhere to glide to: it fades where it is
    fade: (ms = TIMING.closeSmall) => holder.animate([{ opacity: 1 }, { opacity: 0 }], { duration: animationsOn() ? ms : 1, easing: EASE_CLOSE, fill: 'forwards' }).finished.finally(() => holder.remove()),
  }
}

// Let go: the card glides from where it was held to its place, taking its size and losing its frame (4A).
// el: the card in its place (none, or out of sight: the copy fades where it is).
function land(el: HTMLElement | null, held: Held) {
  const to = el?.getBoundingClientRect()
  if (!el || !to?.width || to.bottom < 0 || to.top > window.innerHeight) return void held.fade()
  const from = held.box()
  const held0 = getComputedStyle(held.card)
  const look = { background: held0.backgroundColor, boxShadow: held0.boxShadow }
  held.remove()
  if (!animationsOn()) return
  const zoom = currentZoom()
  const first: Keyframe = { transform: `translate(${(from.left - to.left) / zoom}px, ${(from.top - to.top) / zoom}px)`, ...look }
  const last: Keyframe = { transform: 'none' }
  // A card's size too (a List row keeps its own); its line keeps its height meanwhile
  const list = el.parentElement!
  const isCard = list.matches('.grid, .video-cards') && !el.classList.contains('video-group')
  if (isCard && Math.abs(from.width - to.width) > 1) {
    list.style.gridTemplateRows ||= getComputedStyle(list).gridTemplateRows
    first.width = `${from.width / zoom}px`
    last.width = `${to.width / zoom}px`
  } else if (from.width < to.width - 1) {
    // A row let go as its small picture: it opens from that width
    first.clipPath = `inset(0 ${(to.width - from.width) / zoom}px 0 0)`
    last.clipPath = 'inset(0)' // i18n-ok
  }
  el.classList.add('landing')
  const glide = el.animate([first, last], { duration: TIMING.openSmall, easing: EASE_OPEN })
  afterMoves(() => {
    glide.cancel()
    el.classList.remove('landing')
    list.style.gridTemplateRows = ''
  })
}

// Dropped on a folder: its picture slides into the button, smaller on the way, and the button stays lit until
// it's in (5A). Over once that's done.
const INTO_MS = 300
function flyInto(button: HTMLElement, held: Held, page: HTMLElement) {
  const picture = held.picture()
  const from = picture?.getBoundingClientRect()
  const to = (button.querySelector('.video-cover') ?? button).getBoundingClientRect() // Rewatch's folders: their picture
  void held.fade(INTO_MS * 0.3)
  if (!picture || !from?.width || !to.width || !animationsOn()) return Promise.resolve()
  const zoom = currentZoom()
  const flying = document.createElement('div')
  flying.className = 'video-flying'
  flying.append(picture.cloneNode(true))
  page.append(flying)
  const box = (x: number, y: number, width: number, height: number): Keyframe => ({ transform: `translate(${x / zoom}px, ${y / zoom}px)`, width: `${width / zoom}px`, height: `${height / zoom}px` })
  // An icon keeps its size
  const [width, height] = picture.matches('.video-thumb') ? [32 * zoom, 18 * zoom] : [from.width, from.height]
  button.classList.add('drop-into')
  return flying
    .animate(
      [
        { ...box(from.left, from.top, from.width, from.height), opacity: 1 },
        { opacity: 1, offset: 0.65 },
        { ...box(to.left + (to.width - width) / 2, to.top + (to.height - height) / 2, width, height), opacity: 0 },
      ],
      { duration: INTO_MS, easing: EASE_OPEN },
    )
    .finished.catch(() => {})
    .then(() => {
      flying.remove()
      button.classList.remove('drop-into')
    })
}

// A video that went into a folder and still shows in the list: it comes back in its place, softly (not under
// what's pinned, which the fade would cover)
function comeBack(row: HTMLElement | null) {
  const box = row?.getBoundingClientRect()
  if (row && box && animationsOn() && row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 4))) coverIn(row)
}

// A video's card in the Queue, or its row in the list
const queueCard = (page: HTMLElement, id: string) => page.querySelector<HTMLElement>(`.${QUEUE_BOX} [data-queue-id="${CSS.escape(id)}"]`)
const listRow = (page: HTMLElement, id: string) => page.querySelector<HTMLElement>(`.video-list:not(.${QUEUE_BOX}, .video-top-copy) > [data-item="${CSS.escape(id)}"]`)

// To watch's folder buttons (VideoView's folderButtons), pinned over the list: places to drop a video
// on. The mouse is on them by its height only: beside them is still their line. No need to be exact (6A): a bit
// over or under the lines counts too, and between or beside buttons the nearest that takes it is the one.
// A folder's list (VideoPickList), open under its button while a video rests on it, is one more place: with
// the mouse on it only its lines count, elsewhere only the buttons it doesn't hide.
const BUTTONS = '.video-chips'
const BUTTON = '.video-chip, .video-pick-lines button'
const LIST = '.video-pick-list'
const buttonsOf = (page: HTMLElement) => page.querySelector<HTMLElement>(BUTTONS)
const AROUND = 10 // px over and under the lines
const BESIDE = 60 // px beside a button
const linesOf = (buttons: HTMLElement) => buttons.querySelector('.video-chip-line')!.getBoundingClientRect()
// The open list the mouse is on
function listUnder(buttons: HTMLElement | null, x: number, y: number) {
  const list = buttons?.querySelector<HTMLElement>(LIST)
  const box = list?.getBoundingClientRect()
  return list && box && x >= box.left && x < box.right && y >= box.top && y < box.bottom ? list : null
}
function onButtons(buttons: HTMLElement | null, x: number, y: number) {
  if (!buttons) return false
  if (listUnder(buttons, x, y)) return true
  const { top, bottom } = linesOf(buttons)
  const around = AROUND * currentZoom()
  return y >= top - around && y < bottom + around
}
// Those that take it; the others fade (again each time: opening a folder draws them again)
const thatTake = (places: Iterable<HTMLElement>, takes: (el: HTMLElement) => boolean) =>
  [...places].filter((el) => {
    const taken = takes(el)
    el.classList.toggle('no-drop', !taken)
    return taken
  })
const takingButtons = (buttons: HTMLElement | null, takes: (el: HTMLElement) => boolean) => thatTake(buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? [], takes)
// The one under the mouse, whether it takes it or not, else the nearest that does: on its line first
function aimedAt(buttons: HTMLElement | null, x: number, y: number, taking: HTMLElement[]) {
  const under = document.elementFromPoint(x, y)?.closest<HTMLElement>(BUTTON)
  if (under) return under
  const zoom = currentZoom()
  const open = buttons?.querySelector<HTMLElement>(LIST)
  const cover = open?.getBoundingClientRect()
  const onList = !!listUnder(buttons, x, y)
  let nearest: { el: HTMLElement; dx: number; dy: number } | null = null
  for (const el of taking) {
    if (!!open?.contains(el) !== onList) continue
    const box = el.getBoundingClientRect()
    if (!onList && cover && box.left >= cover.left && box.right <= cover.right && box.top >= cover.top && box.bottom <= cover.bottom) continue
    const dx = Math.max(box.left - x, x - box.right, 0)
    const dy = Math.max(box.top - y, y - box.bottom, 0)
    if (dx > BESIDE * zoom || dy > AROUND * zoom) continue
    if (!nearest || dy < nearest.dy || (dy === nearest.dy && dx < nearest.dx)) nearest = { el, dx, dy }
  }
  return nearest?.el ?? null
}

// Rewatch's page (VideoShelves.tsx; user, 2026-12-31, mockup video-rewatch.html 6A): its folders take what's
// dropped on them, and so do those of the path in the bar, which the Queue's strip leaves in sight.
const shelfPlaces = (page: HTMLElement | null) => [...(page?.querySelectorAll<HTMLElement>('.video-shelf[data-drop-folder]') ?? [])]
const pathPlaces = (page: HTMLElement | null) => [...(page?.querySelectorAll<HTMLElement>('.video-shelf-path > .video-page-name') ?? [])]
const barBottom = (page: HTMLElement) => page.querySelector('.video-toolbar')?.getBoundingClientRect().bottom ?? 0
const isOn = (el: HTMLElement, x: number, y: number, around = 0) => {
  const box = el.getBoundingClientRect()
  return x >= box.left - around && x < box.right + around && y >= box.top - around && y < box.bottom + around
}
// The name the mouse is on in the path, by its height only; between two, the nearest that takes it
const BETWEEN = 24 // px
function pathNameAt(names: HTMLElement[], x: number, taking: HTMLElement[]) {
  const away = (el: HTMLElement) => {
    const { left, right } = el.getBoundingClientRect()
    return Math.max(left - x, x - right, 0)
  }
  const under = names.find((el) => !away(el))
  if (under) return taking.includes(under) ? under : null
  const nearest = taking.reduce<HTMLElement | null>((best, el) => (best && away(best) <= away(el) ? best : el), null)
  return nearest && away(nearest) < BETWEEN * currentZoom() ? nearest : null
}

// Rewatch's folders while one of them (row) is dragged among them: the others slide to make room and an
// outline shows its place, as in the Queue. Where it goes: videoFlow.ts shelfSpot. Off them, or over what
// takes it: its own place. Measured each frame, without the slides (offsetLeft), so the page can scroll and
// the folders change meanwhile.
function shelfOrder(row: HTMLElement, takes: (el: HTMLElement) => boolean) {
  const list = row.parentElement!
  const outline = placeOutline(list)
  const inColumn = !list.matches('.grid')
  let shelves: HTMLElement[] = []
  let place = -1 // among the others (-1: its own, until the mouse is on another)
  const read = () => {
    shelves = [...list.querySelectorAll<HTMLElement>(':scope > .video-shelf:not(.closing)')]
    const index = shelves.indexOf(row)
    return { index, others: shelves.filter((el) => el !== row) }
  }
  function slide(others: HTMLElement[], index: number, slots: Slot[]) {
    others.forEach((el, k) => {
      const [from, to] = [slots[k < index ? k : k + 1], slots[k < place ? k : k + 1]]
      el.style.transform = from === to ? '' : `translate(${to.x - from.x}px, ${to.y - from.y}px)`
    })
  }
  stopGlides(read().others)
  return {
    // Called each frame. onFolders: false over the bar. Gives the folder it would go into.
    at(x: number, y: number, onFolders: boolean) {
      const { index, others } = read()
      const slots = shelves.map((el): Slot => ({ x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight, bottom: el.offsetTop + el.offsetHeight, big: false }))
      const box = list.getBoundingClientRect()
      const zoom = currentZoom()
      if (place < 0 || place > others.length) place = index
      const spot = onFolders ? shelfSpot(slots, place, { x: (x - box.left) / zoom, y: (y - box.top) / zoom }, { inColumn, takes: (k) => takes(others[k]) }) : null
      place = spot ? spot.place : index
      slide(others, index, slots)
      return { into: spot?.into == null ? null : others[spot.into], slot: slots[place] }
    },
    // The outline: none while something takes it
    show: (slot: Slot | null) => outline.at(slot),
    // Its level's folders in their new order (none: not moved)
    moved() {
      const { index, others } = read()
      if (index < 0 || place < 0 || place === index) return null
      return others.toSpliced(place, 0, row).map((el) => el.dataset.dropFolder!)
    },
    // Not moved: the others slide back
    back: () => read().others.forEach((el) => (el.style.transform = '')),
    // Everything as the list draws it, at once. It went into one of them and is leaving the list: its empty
    // place first goes where the free one is, so none of the others jumps as it closes up.
    settle() {
      if (place < 0 || place === shelves.indexOf(row)) return
      const others = shelves.filter((el) => el !== row)
      if (row.isConnected && row.matches('.closing')) list.insertBefore(row, others[place] ?? others[others.length - 1].nextSibling)
      list.classList.add('settling')
      for (const el of others) el.style.transform = ''
      void list.offsetWidth
      list.classList.remove('settling')
    },
    end: () => outline.remove(),
  }
}

// A long folder's list, near its top or bottom edge
const scrollLines = (list: HTMLElement, y: number) => edgeScroll(list.querySelector<HTMLElement>('.video-pick-lines')!, y)

// The mouse in the Queue's own pixels (offsetLeft / offsetTop: no scroll, no transforms), from its title
// line, which never moves; the mouse is in the screen's (zoom)
function queuePoint(list: HTMLElement, x: number, y: number) {
  const head = list.querySelector<HTMLElement>('.video-queue-head')!
  const box = head.getBoundingClientRect()
  return { x: head.offsetLeft + (x - box.left) / currentZoom(), y: head.offsetTop + (y - box.top) / currentZoom() }
}

// While something is lifted, VideoView's bar holds the places it can go to: the Queue's strip (its end),
// Rewatch's (user, 2026-12-31, mockup video-rewatch.html 3) and, on Rewatch's page, its path. drops counts
// drops into and out of the Queue: the list then skips its adding and removing animations (the rows are
// already where they go).
interface BarPlaces { queue: boolean; rewatch: boolean; path?: boolean }
let lifted: BarPlaces | null = null
let lifts = 0
let drops = 0
// The folder a dragged video rests on (data-opens: it has folders inside): VideoView opens its list
// meanwhile, so they can take it too (user, 2026-12-25; a list since 2026-12-31)
let opened: string | null = null
const listeners = new Set<() => void>()
function changed(next: { lifted?: BarPlaces | null; dropped?: boolean; opened?: string | null }) {
  if (next.lifted !== undefined) lifted = next.lifted
  if (next.opened !== undefined) opened = next.opened
  if (next.dropped) drops++
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useVideoLifted = () => useSyncExternalStore(subscribe, () => lifted)
// Shows them at once, to be measured. Gives what hides them: not those of a drag started since.
// None for this one: those of the last drop, whose picture may still be on its way, go now.
function showBarPlaces(places: BarPlaces) {
  const mine = ++lifts
  const some = places.queue || places.rewatch || !!places.path
  if (some || lifted) flushSync(() => changed({ lifted: some ? places : null }))
  return () => {
    if (mine === lifts && lifted) changed({ lifted: null })
  }
}
// The bar on two lines (a small window): the strip takes the second whole, the path keeps the first
function underPath(page: HTMLElement) {
  const strip = page.querySelector<HTMLElement>('.video-bar-place.beside-path')
  const path = page.querySelector<HTMLElement>('.video-shelf-path')
  const tools = page.querySelector<HTMLElement>('.video-toolbar > .reminders-tools')
  if (!strip || !path || !tools || tools.offsetTop < path.offsetTop + path.offsetHeight) return
  strip.classList.add('second-line')
  strip.style.top = `${tools.offsetTop}px`
}
// The one the mouse is on, by its height: Rewatch's is on the right, all the rest is the Queue's (beside
// the path or under it, only from where it starts)
const barPlaces = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('.video-bar-place')]
function barPlaceAt(page: HTMLElement, x: number, y: number) {
  const places = barPlaces(page).filter((el) => y < el.getBoundingClientRect().bottom)
  const isRewatch = (el: HTMLElement) => el.dataset.dropFolder !== undefined
  const reached = (el: HTMLElement) => {
    const { left, top } = el.getBoundingClientRect()
    return el.matches('.second-line') ? y >= top : x >= left
  }
  return places.find((el) => isRewatch(el) && reached(el)) ?? places.find((el) => !isRewatch(el) && (!el.matches('.beside-path') || reached(el))) ?? null
}
export const useQueueDrops = () => useSyncExternalStore(subscribe, () => drops)
export const useOpenedByDrag = () => useSyncExternalStore(subscribe, () => opened)

const OPEN_AFTER_MS = 500 // the mouse resting on a folder button before its list opens
const CLOSE_AFTER_MS = 300 // off both before it closes: it hides videos and other buttons
function restOpens() {
  let on: string | undefined
  let since = 0
  let left = 0 // when the mouse left the open list and its button (0: on one)
  return {
    // Called on each frame with the button under the mouse, and whether it's on the open list
    at(button: HTMLElement | null, onList: boolean) {
      const now = performance.now()
      const id = onList ? undefined : button?.dataset.opens
      if (id !== on) [on, since] = [id, now]
      else if (id && id !== opened && now - since > OPEN_AFTER_MS) changed({ opened: id })
      if (!opened || onList || id === opened) left = 0
      else if (!left) left = now
      else if (now - left > CLOSE_AFTER_MS) {
        left = 0
        changed({ opened: null })
      }
    },
    end: () => opened !== null && changed({ opened: null }),
  }
}

// Press and drag a video row onto a folder (buttons with data-drop-folder: VideoView's folderButtons),
// or onto To sort to take it out of its folder. toQueue: it can also go into the Queue (one the
// Queue would show, not in it yet). A playlist's video (episode) only goes into the Queue.
// toRewatch: puts it there (none: it can't go), from the bar's Rewatch place.
// toFolder: moves it instead of the plain move (Rewatch's page, to say where it went).
// onLift: once it's lifted (several others picked: they drop, it goes alone).
export function dragVideo(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { toQueue, toRewatch, toFolder, episode, onLift }: {
  toQueue?: boolean
  toRewatch?: () => Promise<void>
  toFolder?: (folderId: string | null) => Promise<void>
  episode?: boolean
  onLift?: () => void
}) {
  dragToFolder(event, {
    from: video.folderId,
    accepts: folderRowFor(video, episode),
    move: toFolder ?? ((folderId) => moveToFolder(video, folderId).then(() => {})),
    toQueue: toQueue ? (before, after) => (void watchAgain(video), placeInQueue(video.id, before, after), video.id) : undefined,
    toRewatch,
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
export function dragPicked(event: ReactPointerEvent<HTMLElement>, picked: { video: FeedVideo; episode: boolean }[], { toQueue, toRewatch, onFolder, onQueue, onRewatch }: {
  toQueue: FeedVideo[] // those that can join the Queue
  toRewatch: FeedVideo[] // and Rewatch
  onFolder: (folderId: string | null, going: FeedVideo[]) => Promise<void>
  onQueue: (going: FeedVideo[], before: string | null, after: string | null) => void
  onRewatch: () => Promise<void>
}) {
  const going = (folderId: string | null) => picked.filter(({ video, episode }) => folderTakes(video, episode, folderId) && video.folderId !== folderId).map(({ video }) => video)
  const takes = (el: HTMLElement) => (el.dataset.queueHead !== undefined ? toQueue.length : going(el.dataset.dropFolder || null).length)
  const row = event.currentTarget
  const page = row.closest('.page')
  const pressed = toQueue.find((video) => row.dataset.item === video.id) ?? toQueue[0]
  dragToFolder(event, {
    from: null,
    accepts: (el) => takes(el) > 0,
    move: (folderId) => onFolder(folderId, going(folderId)),
    toQueue: toQueue.length ? (before, after) => (onQueue(toQueue, before, after), pressed.id) : undefined,
    toRewatch: toRewatch.length ? onRewatch : undefined,
    many: {
      count: picked.length,
      takes,
      along: [...(page?.querySelectorAll<HTMLElement>('.video-row.picked') ?? [])].filter((el) => el !== row),
    },
  })
}

// A playlist, by its heading or its row: only into your own folders, or Rewatch. Out of one is by right-click
// (in Rewatch also by the path). toRewatch, toFolder: as dragVideo's.
export function dragPlaylist(event: ReactPointerEvent<HTMLElement>, playlistId: string, from: string | null, { toRewatch, toFolder }: {
  toRewatch?: () => Promise<void>
  toFolder?: (folderId: string | null) => Promise<void>
}) {
  dragToFolder(event, {
    from,
    accepts: (el) => !!el.dataset.dropFolder,
    move: toFolder ?? ((folderId) => changePlaylist(playlistId, { folderId })),
    toRewatch,
  })
}

// One of Rewatch's folders, on its page (user, 2026-12-31, mockup video-rewatch.html 6A): among the others of its
// level (reorder; none while searching, which mixes the levels), into one of them, or onto the path. Not
// for the Queue, so no strip.
export function dragShelf(event: ReactPointerEvent<HTMLElement>, { from, canNest, nest, reorder }: {
  from: string | null // the folder it's in
  canNest: (id: string) => boolean
  nest: (id: string) => Promise<void>
  reorder?: (ids: string[]) => void // the level's folders, in their new order
}) {
  dragToFolder(event, {
    from,
    accepts: (el) => !!el.dataset.dropFolder && canNest(el.dataset.dropFolder),
    move: (folderId) => nest(folderId!),
    reorder,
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
// back loose, an added video shows first among them, as if added now (addedFirst). On the bar's Rewatch
// place: out of it too, into Rewatch (toRewatch, as dragVideo's).
export function dragInQueue(event: ReactPointerEvent<HTMLElement>, video: FeedVideo, { episode, toRewatch, onLift }: {
  episode?: boolean
  toRewatch?: () => Promise<void>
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
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let place = index // how many of the others end up above it
  let out = false // under the Queue: leaves it
  let held: Held | null = null
  const outline = placeOutline(list)
  let over: HTMLElement | null = null // the folder row it would go into, or Rewatch's place
  let hidePlaces = () => {}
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
    // Just over the buttons, between them and the Queue: on them already, not out for a moment
    const overButtons = onButtons(buttons, pointerX, pointerY) || (pointerY > listBottom && onButtons(buttons, pointerX, pointerY + AROUND * currentZoom()))
    const under = pointerY > listBottom // it leaves, the page scrolls there
    const onPlace = barPlaceAt(page!, pointerX, pointerY)
    const folderList = onPlace ? null : listUnder(buttons, pointerX, pointerY)
    if (onPlace) {
      // On the bar's Rewatch place: nothing scrolls
    } else if (overButtons) {
      // Nothing scrolls while aiming at a button, but a long folder's list
      if (folderList) scrollLines(folderList, pointerY)
    } else if (under) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? listBottom)
    else scrollQueue(page!, pointerY)
    const at = queuePoint(list!, pointerX, pointerY)
    // Over the buttons: only one that takes it takes it out of the Queue
    const taking = takingButtons(buttons, buttonTakes)
    const button = overButtons && !onPlace ? aimedAt(buttons, pointerX, pointerY, taking) : null
    const target = onPlace ?? (button && buttonTakes(button) ? button : null)
    opening.at(button, !!folderList)
    out = overButtons || onPlace ? !!target : under
    held?.card.classList.toggle('leaving', out && !target)
    held?.setSmall(overButtons && !onPlace && taking.length > 0)
    setOver(target)
    place = overButtons || onPlace ? index : Math.min(slotAt(slots, at, list!), others.length) // not on one that takes it: back to its place
    // Each of the others to its place in the new order (out: they close up behind it)
    others.forEach((el, k) => toSlot(el, slots[k < index ? k : k + 1], slots[out || k < place ? k : k + 1]))
    outline.at(out ? null : slots[place])
    held?.size(slots[place])
    held?.follow(pointerX, pointerY)
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    finishMoves()
    onLift?.()
    slots = slotsOf(list!, rows).slice(0, rows.length)
    held = holdCopy(row, page!, buttons, startX, startY)
    pinCards(list!, rows, slots)
    list!.classList.add('dragging', 'reordering')
    buttons?.classList.add('dragging')
    hidePlaces = showBarPlaces({ queue: false, rewatch: !!toRewatch })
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
    ignoreDragClick(e)
    const target = over
    setOver(null)
    outline.remove()
    row.classList.remove('lifted', 'copied')
    list!.classList.remove('dragging')
    buttons?.classList.remove('dragging')
    for (const el of buttons?.querySelectorAll(BUTTON) ?? []) el.classList.remove('no-drop')
    const into = e?.type === 'pointerup' && out ? target : null
    const toPlace = !!into && barPlaces(page!).includes(into)
    if (!into) {
      opening.end()
      hidePlaces()
    }
    const id = (el: HTMLElement | undefined) => el?.dataset.queueId ?? null
    if (e?.type === 'pointerup' && (out || place !== index)) {
      // Drawn in the new order at once, then the transforms go without sliding (already in place)
      flushSync(() => {
        if (out) {
          leaveQueue([id(row)!])
          changed({ dropped: true })
        } else placeInQueue(id(row)!, id(others[place]), id(others[place - 1]))
      })
      if (toPlace) void toRewatch!()
      else if (out) {
        const folderId = target ? folderOf(target) : video.folderId
        if (folderId !== video.folderId) void moveToFolder(video, folderId)
        if (!folderId && video.added) void addedFirst(video.id)
      }
      list!.classList.remove('reordering')
      resetCards(list!)
      if (into) {
        // Now that the Queue closed up: a line less moves the buttons
        void flyInto(into, held!, page!).then(() => {
          opening.end()
          hidePlaces()
        })
        if (!toPlace) comeBack(listRow(page!, video.id))
      } else land(out ? listRow(page!, video.id) : row, held!)
      return
    }
    // Not moved: the others slide back, and so does it
    rows.forEach((el, k) => toSlot(el, slots[k], slots[k]))
    afterMoves(() => {
      list!.classList.remove('reordering')
      resetCards(list!)
    })
    land(row.isConnected ? row : null, held!)
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}

// The row held follows the mouse, over the folder buttons and the Queue too. from = the folder it's in
// (null: none). toQueue: it can go into the Queue too (dragVideo), and puts it there (before / after:
// the Queue's videos around the gap), giving the card's id to land on: over its box they open a gap where it would go; over the bar's
// strip, that lights up like a folder (it goes at the end). toRewatch: the bar has a place for that too.
// On Rewatch's page it goes onto its folders and the path's; reorder: it's one of them, which also changes
// place among the others (dragShelf). many: several picked go with it
// (dragPicked): takes = how many a place takes (a lit one says "+3"), along = the other picked rows,
// faint meanwhile.
function dragToFolder(event: ReactPointerEvent<HTMLElement>, { from, accepts, move: moveTo, toQueue, toRewatch, reorder, many, onLift }: {
  from: string | null
  accepts: (row: HTMLElement) => boolean
  move: (folderId: string | null) => Promise<void>
  toQueue?: (before: string | null, after: string | null) => string
  toRewatch?: () => Promise<void>
  reorder?: (ids: string[]) => void
  many?: { count: number; takes: (el: HTMLElement) => number; along: HTMLElement[] }
  onLift?: () => void
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse' || (event.target as HTMLElement).closest('.video-row-action')) return
  const row = event.currentTarget
  const list = row.closest<HTMLElement>('.video-list')
  const page = row.closest<HTMLElement>('.page')
  const folderOf = (el: HTMLElement) => el.dataset.dropFolder || null
  const changesPlace = (el: HTMLElement) => el.matches('.video-bar-place, [data-queue-head]') || (many ? many.takes(el) > 0 : folderOf(el) !== from)
  // A folder button takes it when it changes its place; those without a drop (playlists, channels): never
  const buttons = page && buttonsOf(page)
  const opening = restOpens()
  const buttonTakes = (el: HTMLElement) => el.dataset.dropFolder !== undefined && accepts(el) && changesPlace(el)
  // No button or folder it can go to, and not for the Queue or Rewatch: nowhere to go (Watched has no buttons)
  if (!list || !page || (!toQueue && !toRewatch && !(reorder && shelfPlaces(page).length > 1) && ![...(buttons?.querySelectorAll<HTMLElement>(BUTTON) ?? []), ...shelfPlaces(page), ...pathPlaces(page)].some(buttonTakes))) return

  // The Queue, its gap opens there (none while a search finds nothing in it: only the strip then)
  const queueBox = toQueue ? page.querySelector<HTMLElement>(`.${QUEUE_BOX}`) : null
  const scrollQueue = waitingEdgeScroll()
  const lists = queueBox ? [list, queueBox] : [list]
  const startX = event.clientX
  const startY = event.clientY
  let pointerX = startX
  let pointerY = startY
  let started = false
  let frame = 0
  let over: HTMLElement | null = null
  let spot: QueueSpot | null = null
  let gapAt = -1 // the Queue's place the gap opens at (-1: none)
  let slots: Slot[] = [] // the Queue's, one more than its videos
  let held: Held | null = null
  let hidePlaces = () => {}
  let withPath = false // the path takes it (Rewatch's page)
  const outline = queueBox && placeOutline(queueBox)
  let order: ReturnType<typeof shelfOrder> | null = null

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
      pinCards(box, rows, slots)
    }
    return { rows, place: Math.min(slotAt(slots, queuePoint(box, pointerX, pointerY), box), rows.length) }
  }

  // The gap: the Queue's videos from there move one place on. The last may start a new line, or go
  // under "N more" when that's all that shows (data-room).
  function openGap(next: QueueSpot | null) {
    const at = next && 'rows' in next ? next.place : -1
    if (!queueBox || at === gapAt) return
    gapAt = at
    outline?.at(at < 0 ? null : slots[at])
    held?.size(at < 0 ? null : slots[at])
    const room = Number(queueBox.dataset.room ?? Infinity)
    queueBox.querySelectorAll<HTMLElement>('[data-queue-group]').forEach((el, j) => {
      const to = at < 0 || j < at ? j : j + 1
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
    if (many && lit && !over.matches('.video-bar-place, .video-page-name')) over.dataset.take = `+${many.takes(over)}` // i18n-ok
  }

  // Several: the row as a stack with their count (the app's count badge, bigger) on its top right
  // corner. The badge is over everything and kept in view: a row as wide as the list dragged to the
  // right has its corner past the window's edge.
  let badge: HTMLElement | null = null
  function liftMany() {
    if (!many) return
    held?.card.classList.add('lifted-many')
    badge = document.createElement('span')
    badge.className = 'count-badge drag-count'
    badge.textContent = String(many.count)
    page!.append(badge)
  }
  function placeBadge() {
    if (!badge) return
    const zoom = currentZoom()
    const box = held!.box()
    const right = Math.min(box.right / zoom, page!.getBoundingClientRect().right / zoom - 16)
    Object.assign(badge.style, { left: `${right - badge.offsetWidth + 8}px`, top: `${box.top / zoom - 8}px` })
  }

  // Each frame, as the page can scroll and rows can open under a mouse that doesn't move
  function tick() {
    if (!row.isConnected) return end()
    // The bar's places (VideoView): the strip takes it to the Queue's end, the other to Rewatch. No
    // scrolling over them, the page scrolls up just under them instead
    const strip = barPlaceAt(page!, pointerX, pointerY)
    const bottom = barBottom(page!)
    const onPath = withPath && !strip && pointerY < bottom
    const onStrip = !!strip || onPath
    const onRewatch = strip?.dataset.dropFolder !== undefined
    const names = pathPlaces(page!)
    const pathTaking = withPath ? thatTake(names, buttonTakes) : []
    const pathName = onPath ? pathNameAt(names, pointerX, pathTaking) : null
    // Rewatch's folders: not under the pinned bar
    const onFolders = !onStrip && pointerY >= bottom
    const among = order?.at(pointerX, pointerY, onFolders)
    const near = !onFolders ? [] : among ? (among.into ? [among.into] : []) : shelfPlaces(page!).filter((el) => isOn(el, pointerX, pointerY, AROUND * currentZoom()) && buttonTakes(el))
    const shelf = among ? among.into : near.find((el) => isOn(el, pointerX, pointerY)) ?? null
    // The buttons are pinned over what scrolls under them, the Queue is above them
    const overButtons = !onStrip && onButtons(buttons, pointerX, pointerY)
    const folderList = onStrip ? null : listUnder(buttons, pointerX, pointerY)
    const overQueue = !!queueBox && !onStrip && !overButtons && pointerY < queueBox.getBoundingClientRect().bottom
    if (folderList) scrollLines(folderList, pointerY)
    else if (overQueue) scrollQueue(page!, pointerY)
    else if (!onStrip && !overButtons) edgeScroll(page!, pointerY, buttons?.getBoundingClientRect().bottom ?? (withPath || order ? bottom : barPlaces(page!)[0]?.getBoundingClientRect().bottom))
    const taking = takingButtons(buttons, buttonTakes)
    const button = overButtons ? aimedAt(buttons, pointerX, pointerY, taking) : null
    opening.at(button, !!folderList)
    spot = onRewatch ? null : strip ? { head: strip } : overQueue ? queueSpot(queueBox!) : null
    openGap(spot)
    setOver(onRewatch ? strip : spot ? ('head' in spot ? spot.head : null) : button && buttonTakes(button) ? button : pathName ?? shelf)
    held?.setSmall((overButtons && taking.length > 0) || near.length > 0)
    held?.follow(pointerX, pointerY)
    placeBadge()
    if (among) order!.show(over ? null : among.slot)
    else row.classList.toggle('home', !spot && !over) // its own place outlined: it goes back there
    frame = requestAnimationFrame(tick)
  }

  const move = (e: PointerEvent) => {
    pointerX = e.clientX
    pointerY = e.clientY
    if (started || Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return
    started = true
    finishMoves()
    onLift?.()
    held = holdCopy(row, page!, buttons, startX, startY)
    liftMany()
    for (const el of many?.along ?? []) el.classList.add('along') // the other picked rows faint
    for (const el of lists) el.classList.add('dragging', 'reordering')
    buttons?.classList.add('dragging')
    if (reorder) order = shelfOrder(row, buttonTakes)
    withPath = pathPlaces(page!).some(buttonTakes)
    hidePlaces = showBarPlaces({ queue: !!toQueue, rewatch: !!toRewatch, path: withPath })
    underPath(page!)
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
    ignoreDragClick(e)
    const target = over
    const into = e?.type === 'pointerup' ? spot : null
    const toFolder = e?.type === 'pointerup' && !into && !!target && changesPlace(target)
    setOver(null)
    outline?.remove()
    order?.end()
    row.classList.remove('home')
    badge?.remove()
    for (const el of lists) el.classList.remove('dragging')
    buttons?.classList.remove('dragging')
    for (const el of buttons?.querySelectorAll(BUTTON) ?? []) el.classList.remove('no-drop')
    const inBar = toFolder && target.matches('.video-bar-place, .video-page-name') // it stays while the picture goes into it
    if (toFolder) void flyInto(target, held!, page!).then(() => {
      opening.end()
      if (inBar) hidePlaces()
    })
    else opening.end()
    // Several: those that went stay faint until the list closes up without them; the others come back
    // when the picks drop (VideoView, once moved), or now when nothing was dropped
    if (!toFolder && !into) for (const el of many?.along ?? []) el.classList.remove('along')
    if (toFolder) {
      closeGap()
      if (!inBar) hidePlaces()
      const moved = target.matches('.video-bar-place') ? toRewatch!() : moveTo(folderOf(target))
      landInFolder(row, moved, order?.settle)
      if (many) void moved.catch(() => {}).then(() => window.setTimeout(() => many.along.forEach((el) => el.classList.contains('closing') || el.classList.remove('along')), LAND_WAIT_MS))
      return
    }
    if (into) {
      // Drawn in the Queue at once, then the gap goes without sliding (already in place)
      let landOn = ''
      const id = (el: HTMLElement | undefined) => el?.dataset.queueId ?? null
      flushSync(() => {
        if ('head' in into) landOn = toQueue!(null, null)
        else landOn = toQueue!(id(into.rows[into.place]), id(into.rows[into.place - 1]))
        hidePlaces()
        changed({ dropped: true })
      })
      if (many) for (const el of many.along) el.classList.remove('along')
      row.classList.remove('lifted', 'copied') // still listed when it's among a playlist's
      for (const el of lists) el.classList.remove('reordering')
      const box = page!.querySelector<HTMLElement>(`.${QUEUE_BOX}`)
      if (box) resetCards(box)
      land(queueCard(page!, landOn), held!)
      return
    }
    const ids = e?.type === 'pointerup' ? order?.moved() : null
    if (ids) {
      // Drawn in the new order at once, then the slides go (already in place)
      flushSync(() => {
        reorder!(ids)
        hidePlaces()
        changed({ dropped: true })
      })
      list!.classList.remove('reordering')
      order!.settle()
    } else {
      order?.back()
      closeGap()
      flushSync(hidePlaces)
    }
    row.classList.remove('lifted', 'copied')
    land(row.isConnected ? row : null, held!)
  }

  // The Queue's cards slide back, then they're as it draws them
  function closeGap() {
    openGap(null)
    afterMoves(() => {
      for (const el of lists) el.classList.remove('reordering')
      if (queueBox) resetCards(queueBox)
    })
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey)
}

// Dropped on a folder: its picture goes into the button (flyInto) while its place in the list stays empty,
// until the list is redrawn. Leaving the list (useListItems shrinks it out: the same element, marked closing),
// that place closes up. Still shown (All videos, a channel): it comes back there.
// then: done as that place starts to close up.
const LAND_WAIT_MS = 100 // the list redraws a few frames after the move is saved (~40 ms in the pane)
function landInFolder(row: HTMLElement, moved: Promise<void>, then?: () => void) {
  let since = 0
  const settle = (now: number) => {
    const leaving = row.classList.contains('closing')
    since ||= now
    if (row.isConnected && !leaving && now - since < LAND_WAIT_MS) return void requestAnimationFrame(settle)
    row.classList.remove('lifted', 'copied')
    if (leaving) row.classList.add('sent')
    then?.()
    if (!leaving && row.isConnected) comeBack(row)
  }
  void moved.catch(() => {}).then(() => requestAnimationFrame(settle))
}

type QueueSpot = { head: HTMLElement } | { rows: HTMLElement[]; place: number }

// To watch's folder buttons (VideoView's folderButtons, user 2026-12-25; the column of names before): a
// folder pressed and dragged. Its button lifts and follows the mouse; those of its line slide to where
// they'd go once it's dropped, from line to line when the width needs it (videoFlow.ts). It never leaves
// its level that way (up a level: right-click Move out). The mouse on the middle half of another
// folder's button (data-nest, one canNest takes): into it, that button blue, the dragged one just under
// its name, the others back in place. Places are measured once, from the line's own corner (in CSS
// pixels: no zoom), so they stay right while the page scrolls. Let go, it glides into its place, like the
// Board's cards (into another folder: it fades there, the others close up). Esc puts it back.
// The same in the list under a folder's ▾ (VideoPickList): its line, with those inside it, only moves up
// and down; the middle half of a line's height = into that folder.
export function dragFolder(event: ReactPointerEvent<HTMLElement>, { reorder, canNest, nest }: {
  reorder: (ids: string[]) => void // the level's folders, in their new order
  canNest: (id: string) => boolean
  nest: (id: string) => void
}) {
  if (event.button !== 0 || event.pointerType !== 'mouse') return
  const chip = event.currentTarget
  const line = chip.parentElement
  const inList = chip.matches('.video-pick-folder')
  const buttons = chip.closest<HTMLElement>(inList ? LIST : BUTTONS)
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
  const inside = (box: Box, x: number, y: number) =>
    inList
      ? y > box.top + box.height / 4 && y < box.top + (box.height * 3) / 4
      : y >= box.top && y < box.top + box.height && x > box.left + box.width / 4 && x < box.left + (box.width * 3) / 4

  // A screen place in the line's own pixels
  function inLine(x: number, y: number) {
    const corner = line!.getBoundingClientRect()
    return { x: (x - corner.left) / currentZoom(), y: (y - corner.top) / currentZoom() }
  }

  function tick() {
    if (!chip.isConnected) return end()
    if (inList) scrollLines(buttons!, pointerY)
    const at = inLine(pointerX, pointerY)
    const target = targetBoxes.findIndex((box) => inside(box, at.x, at.y))
    into = target < 0 ? null : targets[target]
    for (const el of targets) el.classList.toggle('drop-into', el === into)
    if (into) {
      place = index
      for (const el of items) if (el !== chip) el.style.transform = ''
      const box = targetBoxes[target]
      chip.style.transform = `translate(${inList ? 0 : box.left + 14 - own.left}px, ${box.top + box.height - 4 - own.top}px)`
    } else if (inList) {
      const grabbed = inLine(startX, startY).y + scrolled()
      chip.style.transform = `translateY(${at.y - grabbed}px)`
      // Before the first one whose middle is under the mouse; those between slide by its height
      place = otherBoxes.findIndex((box) => at.y < box.top + box.height / 2)
      if (place < 0) place = others.length
      others.forEach((el, k) => {
        const by = k < index && k >= place ? own.height : k >= index && k < place ? -own.height : 0
        el.style.transform = by ? `translateY(${by}px)` : ''
      })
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

  // How far the list scrolled since it was lifted (a place in the line moves with it)
  const lines = inList ? buttons.querySelector<HTMLElement>('.video-pick-lines') : null
  let scrollStart = 0
  const scrolled = () => (lines ? scrollStart - lines.scrollTop : 0)

  function lift() {
    scrollStart = lines?.scrollTop ?? 0
    stopGlides(items) // the last one dropped, still on its way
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
      const { marginLeft, marginRight, flexGrow, flexBasis } = getComputedStyle(el)
      // The channels' pictures fill their line, but only need their least width to stay on it
      const width = flexGrow === '0' ? el.getBoundingClientRect().width / zoom : parseFloat(flexBasis)
      return width + parseFloat(marginLeft) + parseFloat(marginRight)
    })
    targets = [...buttons!.querySelectorAll<HTMLElement>('[data-nest]')].filter((el) => !chip.contains(el) && canNest(el.dataset.nest!))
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
    window.removeEventListener('keydown', onKey, true)
    if (!started) return
    // Where it's let go (as dragToFolder's)
    if (e instanceof PointerEvent && e.type === 'pointerup' && chip.isConnected) {
      pointerX = e.clientX
      pointerY = e.clientY
      tick()
      cancelAnimationFrame(frame)
    }
    ignoreDragClick(e)
    const dropped = e?.type === 'pointerup'
    for (const el of targets) el.classList.remove('drop-into')
    const held = chip.getBoundingClientRect()
    const shadow = getComputedStyle(chip).boxShadow
    const rest = items.filter((el) => el !== chip)
    let places = placesOf(rest)
    if (dropped && into) {
      // It stays shown under that folder until the buttons are drawn with it inside (its line open: it
      // glides there)
      const id = CSS.escape(chip.dataset.block!)
      const fade = fadeCopy(chip, buttons!)
      const since = performance.now()
      nest(into.dataset.nest!)
      const settle = () => {
        if (chip.isConnected && performance.now() - since < 1000) {
          places = placesOf(rest)
          return void requestAnimationFrame(settle)
        }
        putBack()
        glideFrom(places)
        const now = buttons!.querySelector(`[data-block="${id}"]`)
        if (now) landFrom(now, held, shadow)
        else fade()
      }
      settle()
      return
    }
    putBack()
    if (dropped && place !== index) {
      const ids = others.map((el) => el.dataset.block!)
      ids.splice(place, 0, chip.dataset.block!)
      // Drawn in the new order at once; the list skips its animations (moved, not added)
      flushSync(() => {
        reorder(ids)
        changed({ dropped: true })
      })
    }
    glideFrom(places)
    if (chip.isConnected) landFrom(chip, held, shadow)
  }

  // Without the slide: everything in its place at once
  function putBack() {
    buttons!.classList.remove('dragging', 'reordering')
    chip.classList.remove('lifted')
    for (const el of items) el.style.transform = ''
  }

  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('keydown', onKey, true) // the list's own Escape would keep it
}
