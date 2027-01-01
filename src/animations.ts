// Opening and closing animations. Opening ones are plain CSS (index.css, "Opening and closing
// animations"). Closing: React removes a closed window at once, so a watcher puts the removed
// element back for a moment, plays its closing animation, then removes it. It no longer belongs
// to React, and nothing in it can be clicked (inert).

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { currentZoom } from './appearance'
import { takeGlow, type Glow } from './syncGlow'

// The app's timings, all in one place (picked by the user, DECISIONS.md "Wish list"): big things
// (windows, side panels, reminder cards, the sync message) and small ones (menus, sections, items
// in lists, tab lines). Closing ≈ 70% of opening. Also CSS variables for index.css (--open-big…).
export const TIMING = {
  openBig: 400,
  closeBig: 280,
  openSmall: 240,
  closeSmall: 170,
  openPhone: 340, // side panels on the phone: a bit quicker
  closePhone: 240,
  peekIn: 260, // the sidebar opened by hovering (App.tsx): quicker, it should feel at hand
  peekOut: 180,
  unfold: 340, // a notification opens in place, in the PC's pop-up (popupUnfold.ts; user, 2026-12-31)
  refold: 240,
}
export const EASE_OPEN = 'cubic-bezier(0.32, 0.72, 0, 1)' // gentle start, smooth stop: things arriving
export const EASE_CLOSE = 'cubic-bezier(0.4, 0, 0.6, 0.6)' // things leaving
// Windows come from (and go back to) a bit lower: they "settle in". No scaling (it was 94%): a
// scaled window's text is drawn blurry until it's at full size, then snaps a hair into place
// (dropdowns most), so windows only rise; an email in the pop-up grows out of its card (popupReader.ts).
const SETTLE = 'translateY(8px)'

const root = document.documentElement.style
for (const [name, ms] of Object.entries(TIMING)) root.setProperty(`--${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, `${ms}ms`)
root.setProperty('--ease-open', EASE_OPEN)
root.setProperty('--ease-close', EASE_CLOSE)
root.setProperty('--settle', SETTLE)

// Settings → Animations (see appearance.ts)
export function animationsOn() {
  return !document.documentElement.classList.contains('no-animations')
}

// Side panels: "slide-in" when opened after the app started (index.css). Decided once, when
// the panel appears: a panel already open at start never gets the slide. (Adding the class later,
// or switching the animation on with .ready, would start the slide right then.)
export function useSlideIn() {
  const [later] = useState(() => document.documentElement.classList.contains('ready'))
  return later ? ' slide-in' : ''
}

// A menu folds up from the bottom (its shadow, up to 24px around, stays visible)
const FOLD = [{ clipPath: 'inset(-24px)' }, { clipPath: 'inset(0 -24px 100% -24px)' }]
// What opened upward (the taskbar pop-ups, a menu over its button): folds down into it
const FOLD_DOWN = [{ clipPath: 'inset(-24px)' }, { clipPath: 'inset(100% -24px 0 -24px)' }]

// A closing animation (big things by default)
export function play(el: Element | null, keyframes: Keyframe[], duration = TIMING.closeBig) {
  return el?.animate(keyframes, { duration, easing: EASE_CLOSE, fill: 'forwards' })
}

// Collapsible things (note sections, Board groups and cards) grow open and shrink shut, from or
// to their natural height ("auto" can be animated thanks to interpolate-size, index.css :root).
// overflow: hidden also keeps their content's own margins inside, so nothing jumps at the end.
function heightFrames(el: Element, display?: string): Keyframe[] {
  const shut = { ...FLAT, marginTop: '0px', marginBottom: '0px', overflow: 'hidden', display }
  const open = { ...upright(el), overflow: 'hidden', display }
  return [shut, open]
}

// Its height with everything around it, flat (0) or as it is (padding and borders too: a
// height of 0 alone would still leave them)
const FLAT = { height: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' }

export function upright(el: Element) {
  const style = getComputedStyle(el)
  const { marginTop, marginBottom, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth } = style
  return { height: 'auto', marginTop, marginBottom, paddingTop, paddingBottom, borderTopWidth, borderBottomWidth }
}

export function growOpen(el: Element | null | undefined) {
  if (!el || !animationsOn()) return
  el.animate(heightFrames(el), { duration: TIMING.openSmall, easing: EASE_OPEN })
}

// For something just hidden (display: none): shown again while it shrinks
export function shrinkShut(el: Element | null | undefined, display = 'block') {
  if (!el || !animationsOn()) return
  el.animate(heightFrames(el, display).reverse(), { duration: TIMING.closeSmall, easing: EASE_CLOSE })
}

// Things the text editor hides (a folded link group's lines): they shrink while still shown, then
// done() hides them. Copies can't be used there: the editor would read them as typed text.
export function shrinkThen(els: Element[], done: () => void) {
  if (els.length === 0 || !animationsOn()) return done()
  const frames = els.map((el) => heightFrames(el).reverse())
  const animations = els.map((el, i) => el.animate(frames[i], { duration: TIMING.closeSmall, easing: EASE_CLOSE, fill: 'forwards' }))
  void Promise.all(animations.map((animation) => animation.finished)).finally(() => {
    try {
      done()
    } finally {
      animations.forEach((animation) => animation.cancel())
    }
  })
}

// A Board card or group folding (not on its first render): grow open or shrink shut. A group's
// cards are removed when it folds: its click calls closeCopy() to shrink them.
export function useFoldAnimation(folded: boolean, content: () => Element | null | undefined) {
  const last = useRef(folded)
  useLayoutEffect(() => {
    if (last.current === folded) return
    last.current = folded
    if (folded) shrinkShut(content())
    else growOpen(content())
  }, [folded])
}

// Items of a list (Board cards and groups, games in My games). Added to a list already on screen:
// it grows in. Removed from a list that stays: a copy of it, made before React empties it (a
// card's text editor is taken out), shrinks and fades out, and the items after it close the gap.
// Neither when the whole list appears or goes (opening the Board, another games tab: a new list).
// In a grid (game covers): a fade instead, the other tiles glide to their new places. No scaling.
const listSeen = new WeakMap<Element, number>() // when each list first showed an item

export function useListItem(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    const list = el?.parentElement
    if (!el || !list) return
    const seen = listSeen.get(list)
    if (seen === undefined) listSeen.set(list, performance.now())
    else if (performance.now() - seen > 300 && animationsOn() && !dropping(list)) {
      // Measured without a running one (React runs this twice in development); sync's tint stays
      el.getAnimations().forEach((animation) => animation.id !== TINT_ID && animation.cancel())
      itemIn(el, list)
      if (takeGlow(el.dataset.cardId, 'added')) syncTint(el, 'added')
    }
    return () => {
      if (!animationsOn() || dropping(list)) return
      const copy = el.cloneNode(true) as HTMLElement
      const next = el.nextSibling
      queueMicrotask(() => {
        // Still there (React's test run in development), or its whole list went too
        if (el.isConnected || !list.isConnected) return
        itemOut(copy, list, next?.parentNode === list ? next : null, takeGlow(el.dataset.cardId, 'removed'))
      })
    }
  }, [])
}

// A Board card just dropped (Board.tsx), in another group too: it glides, it doesn't grow in or shrink out
const dropping = (list: Element) => !!list.closest('.dropping')

// A list that can be empty (the Board, a group): known as on screen even before its first item
export function useList(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !listSeen.has(el)) listSeen.set(el, performance.now())
  })
}

// A sharp fade-in: a cover the color of what's behind el, placed over it, fades away. el itself
// is never see-through: an opacity fade draws its text without ClearType (soft), then sharp at
// the end with a 1px snap (index.css, "Windows"). The cover fades through a registered variable
// (--cover), which the browser can't hand to the graphics card.
// skip: px at its top left out (scrolled under a pinned bar, which the cover would hide).
export function coverIn(el: HTMLElement, skip = 0) {
  if (el.nextElementSibling?.matches('.fade-cover')) return // React runs it twice in development
  const cover = document.createElement('div')
  cover.className = 'fade-cover'
  Object.assign(cover.style, {
    left: `${el.offsetLeft}px`,
    top: `${el.offsetTop + skip}px`,
    width: `${el.offsetWidth}px`,
    height: `${Math.max(0, el.offsetHeight - skip)}px`,
    background: backgroundBehind(el),
  })
  el.after(cover)
  cover
    .animate([{ '--cover': 1 }, { '--cover': 0 }], { duration: TIMING.openSmall, easing: EASE_OPEN })
    .finished.finally(() => cover.remove())
}

// The first background color under el (its own isn't counted: the cover stands for "not there yet")
function backgroundBehind(el: Element) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const color = getComputedStyle(node).backgroundColor
    if (!isClear(color)) return color
  }
  return 'var(--bg)'
}

function isClear(color: string) {
  return color === 'transparent' || color.startsWith('rgba(0, 0, 0, 0)')
}

// Pages (a note, Games, Reminders, the empty page) crossfade when switching tabs: the new one
// fades in (coverIn) while a copy of the old one (made before React empties it), on top, fades
// out. Not when the app starts.
export function usePage(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    const body = el?.parentElement
    if (!el || !body) return
    if (document.documentElement.classList.contains('ready') && animationsOn()) coverIn(el)
    return () => {
      if (!animationsOn()) return
      const copy = el.cloneNode(true) as HTMLElement
      const scroller = el.matches('.page') ? el : el.querySelector('.page')
      const scroll = scroller?.scrollTop ?? 0
      const place = { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }
      const next = el.nextSibling
      queueMicrotask(() => {
        if (el.isConnected || !body.isConnected) return
        // Where it was, over the new page (.body is position: relative), and over the new page's
        // cover: same level, placed after it (under it, the old page vanished at once: a blink).
        // Not higher: the sidebar opened by hovering ☰ (level 11) stays on top.
        Object.assign(copy.style, {
          position: 'absolute',
          left: `${place.left}px`,
          top: `${place.top}px`,
          width: `${place.width}px`,
          height: `${place.height}px`,
          zIndex: '10',
        })
        copy.classList.add('closing')
        copy.inert = true
        const cover = [...body.children].find((child) => child.matches('.fade-cover'))
        if (cover) cover.after(copy)
        else body.insertBefore(copy, next?.parentNode === body ? next : null)
        const copyScroller = copy.matches('.page') ? copy : copy.querySelector('.page')
        if (copyScroller) copyScroller.scrollTop = scroll
        copy
          .animate([{ opacity: 1 }, { opacity: 0 }], { duration: TIMING.closeSmall, easing: EASE_CLOSE, fill: 'forwards' })
          .finished.finally(() => copy.remove())
      })
    }
  }, [])
}

// The same for lists without their own item components (note tabs, the sidebar's notes, the
// Reminders list): items are found by their data-item attribute (unique key) inside `ref`. An
// item grows in when its list (its parent) was already showing items, and shrinks out when its
// list stays. reset: when it changes, the list changes all at once (a search, a filter): none.
// glows: items sync brought or deleted get its green / red tint (the sidebar's notes).
// More items than this arriving or leaving at once: they just appear or go (each animated one
// measures the page; hundreds froze the app, a big Video folder folding)
const MANY_AT_ONCE = 40

interface Tracked {
  el: HTMLElement
  parent: HTMLElement | null
}

export function useListItems(ref: RefObject<HTMLElement | null>, reset?: unknown, glows = false) {
  const last = useRef<{ items: Map<string, Tracked>; reset: unknown } | null>(null)
  useLayoutEffect(() => {
    const root = ref.current
    const items = new Map<string, Tracked>()
    root?.querySelectorAll<HTMLElement>('[data-item]').forEach((el) => {
      items.set(el.dataset.item!, { el, parent: el.parentElement })
    })
    const prev = last.current
    last.current = root ? { items, reset } : null
    if (!prev || !root || prev.reset !== reset || !animationsOn()) return

    const parents = new Set([...prev.items.values()].map((item) => item.parent))
    const arriving = [...items].filter(([key, { parent }]) => !prev.items.has(key) && parent && (parents.has(parent) || parent === root))
    const animateIn = arriving.length <= MANY_AT_ONCE
    for (const [key, { el, parent }] of arriving) {
      if (animateIn) itemIn(el, parent!)
      if (glows && takeGlow(key, 'added')) syncTint(el, 'added')
    }
    if (glows) for (const [key, { el }] of items) if (prev.items.has(key) && takeGlow(key, 'edited')) syncTint(el, 'edited')
    const order = [...prev.items.keys()]
    const leaving = order.filter((key) => {
      const { el, parent } = prev.items.get(key)!
      return !items.has(key) && !el.isConnected && !!parent?.isConnected
    })
    // Many at once (a big folder folding): they just go, like a reset
    if (leaving.length > MANY_AT_ONCE) return
    leaving.forEach((key) => {
      const { el, parent } = prev.items.get(key)!
      // Back where it was: before the next item that's still in the same list
      const next = order
        .slice(order.indexOf(key) + 1)
        .map((after) => items.get(after)?.el)
        .find((after) => after?.parentElement === parent)
      itemOut(el, parent!, next ?? null, glows && takeGlow(key, 'removed'))
    })
  })
}

function isGrid(list: Element) {
  return getComputedStyle(list).display === 'grid'
}

// Gone ↔ there. In a column: its height, margins and the gap after it (the last gap goes with it).
// In a row (note tabs): the same with its width. In a grid: nothing moves. A leaving item also
// fades (soft only while it goes); an arriving one fades in under a cover instead (itemIn).
export function itemFrames(el: Element, list: Element, leaving = false): Keyframe[] {
  const fade = (frames: Keyframe[]) => (leaving ? [{ ...frames[0], opacity: 0 }, { ...frames[1], opacity: 1 }] : frames)
  if (isGrid(list)) return fade([{}, {}]) // no scaling (blurry, then snaps)
  const listStyle = getComputedStyle(list)
  if (listStyle.display.endsWith('flex') && !listStyle.flexDirection.startsWith('column')) {
    const gap = parseFloat(listStyle.columnGap) || 0
    const style = getComputedStyle(el)
    const sides = ['minWidth', 'paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'marginLeft'] as const
    const gone: Keyframe = { width: '0px', marginRight: `${-gap}px`, overflow: 'hidden' }
    const there: Keyframe = { width: 'auto', marginRight: style.marginRight, overflow: 'hidden' }
    for (const side of sides) {
      gone[side] = '0px'
      there[side] = style[side]
    }
    return fade([gone, there])
  }
  const gap = parseFloat(getComputedStyle(list).rowGap) || 0
  const gone = { ...FLAT, marginTop: '0px', marginBottom: `${-gap}px` }
  return fade([{ ...gone, overflow: 'hidden' }, { ...upright(el), overflow: 'hidden' }])
}

// An item arriving: it grows in (itemFrames) and its content fades in under a cover of its own
// background (or of what's behind it), like a window's (index.css). The item itself is never
// see-through: its text keeps ClearType, no 1px snap at the end.
export function itemIn(el: HTMLElement, list: Element, duration = TIMING.openSmall) {
  const frames = itemFrames(el, list)
  const growing = Object.keys(frames[0]).length ? el.animate(frames, { duration, easing: EASE_OPEN }) : undefined
  if (el.querySelector(':scope > .fade-cover')) return growing // React runs it twice in development
  const cover = document.createElement('div')
  cover.className = 'fade-cover inside' // i18n-ok
  // Its own background, live (index.css: inherit), as it may still change (a new card starts
  // editing); when it has none, what's behind it
  if (isClear(getComputedStyle(el).backgroundColor)) cover.style.background = backgroundBehind(el)
  // Held inside the item (and clipped by it while it grows)
  const placed = getComputedStyle(el).position === 'static'
  if (placed) el.style.position = 'relative'
  el.append(cover)
  cover
    .animate([{ '--cover': 1 }, { '--cover': 0 }], { duration, easing: EASE_OPEN })
    .finished.finally(() => {
      cover.remove()
      if (placed) el.style.position = ''
    })
  return growing
}

// tinted: deleted by sync, so it's red for a moment first (syncTint)
function itemOut(copy: HTMLElement, list: Element, next: Node | null, tinted = false) {
  asCopy(copy)
  list.insertBefore(copy, next)
  const tint = tinted ? syncTint(copy, 'removed') : undefined
  if (tint) void tint.finished.finally(() => shrinkAway(copy, list))
  else shrinkAway(copy, list)
}

// Not found as the item itself (it has the same ids), nothing in it reacts
const ITEM_IDS = ['data-card-id', 'data-line', 'data-item', 'data-block', 'data-nest', 'data-opens', 'data-drop-folder']
export function asCopy(copy: HTMLElement) {
  for (const el of [copy, ...copy.querySelectorAll(ITEM_IDS.map((name) => `[${name}]`).join())]) {
    for (const name of ITEM_IDS) el.removeAttribute(name)
  }
  copy.classList.add('closing')
  copy.inert = true
}

function shrinkAway(copy: HTMLElement, list: Element) {
  const grid = isGrid(list)
  const animation = copy.animate(itemFrames(copy, list, true).reverse(), { duration: TIMING.closeSmall, easing: EASE_CLOSE, fill: 'forwards' })
  animation.finished.finally(() => {
    if (!grid) return copy.remove()
    // The other tiles glide from where they were to their new places: by their position, on whole
    // screen pixels (.gliding, index.css), never a transform (soft text, then a 1px snap). Tiles
    // leaving together glide the others once (each glide measures the whole grid).
    if (!glideBatches.has(list)) {
      glideBatches.set(list, placesOf(list.children))
      queueMicrotask(() => glideAll(list)) // after the other tiles that finished in this frame
    }
    copy.remove()
  })
}

const glideBatches = new Map<Element, Places>()

function glideAll(list: Element) {
  const before = glideBatches.get(list)!
  glideBatches.delete(list)
  glideFrom(new Map([...before].filter(([child]) => child.parentElement === list)))
}

// Where things are on screen, before they change place
type Places = Map<Element, DOMRect>
export const placesOf = (els: Iterable<Element>): Places => new Map([...els].map((el) => [el, el.getBoundingClientRect()]))

// Now in their new places: each glides there from where it was. None of them inside another (it would
// move twice).
export function glideFrom(before: Places) {
  if (!animationsOn()) return
  // A glide still running (two removed quickly) stops, so "after" is the real place
  stopGlides(before.keys())
  const offScreen = (box: DOMRect) => box.bottom < 0 || box.top > innerHeight
  const after = placesOf([...before.keys()].filter((el) => el.isConnected))
  after.forEach((to, el) => {
    const from = before.get(el)!
    if (!offScreen(from) || !offScreen(to)) glide(el, from, to)
  })
}

export function stopGlides(els: Iterable<Element>) {
  for (const el of els) {
    el.getAnimations().forEach((animation) => animation.id === GLIDE_ID && animation.cancel())
    el.classList.remove('gliding', 'landing')
  }
}

// Let go after a drag: it glides to its place from where it was held, over the others, losing the
// shadow it was lifted with
export function landFrom(el: Element, held: DOMRect, shadow: string) {
  if (!animationsOn()) return
  stopGlides([el])
  const own = getComputedStyle(el).boxShadow
  const and = own === 'none' ? '' : `${own}, ` // i18n-ok
  el.classList.add('landing')
  glide(el, held, el.getBoundingClientRect(), [{ boxShadow: and + shadow }, { boxShadow: `${and}0 0 0 transparent` }]) // i18n-ok
}

// Let go where it no longer shows (into a folded group, into a folder): a copy of it fades where it was
// held. Copied now, shown when what this returns is called (it's gone by then). box: what it's put in.
export function fadeCopy(el: HTMLElement, box: HTMLElement) {
  const copy = el.cloneNode(true) as HTMLElement
  const held = el.getBoundingClientRect()
  asCopy(copy)
  return () => {
    if (!animationsOn()) return
    const corner = box.getBoundingClientRect()
    const zoom = currentZoom()
    Object.assign(copy.style, {
      position: 'absolute',
      margin: '0',
      transform: 'none',
      left: `${(held.left - corner.left) / zoom + box.scrollLeft - box.clientLeft}px`,
      top: `${(held.top - corner.top) / zoom + box.scrollTop - box.clientTop}px`,
      width: `${held.width / zoom}px`,
      height: `${held.height / zoom}px`,
    })
    box.append(copy)
    void play(copy, [{ opacity: 1 }, { opacity: 0 }], TIMING.closeSmall)!.finished.finally(() => copy.remove())
  }
}

function glide(el: Element, from: DOMRect, to: DOMRect, more: Keyframe[] = [{}, {}]) {
  const zoom = currentZoom()
  const [dx, dy] = [(from.left - to.left) / zoom, (from.top - to.top) / zoom]
  if (Math.hypot(dx, dy) < 0.5 && !more[0].boxShadow) return
  el.classList.add('gliding')
  const frames = [{ '--glide-x': `${dx}px`, '--glide-y': `${dy}px`, ...more[0] }, { '--glide-x': '0px', '--glide-y': '0px', ...more[1] }]
  const animation = el.animate(frames, { id: GLIDE_ID, duration: TIMING.openSmall, easing: EASE_OPEN })
  animation.onfinish = () => el.classList.remove('gliding', 'landing')
}

const GLIDE_ID = 'glide' // i18n-ok

// Sync's tint (syncGlow.ts, DECISIONS.md "Sync changes tinted green / red"): the item's
// background turns green (new), blue (edited) or red (deleted), under its text, for 2 s. Green
// and blue then fade; a red item then shrinks away still red (the animation holds its end).
// An inset shadow covering the whole box, added to the item's own shadows (a folded group's pile).
const TINT = { in: 200, hold: 2000, out: 800 }
const TINT_COLORS = { added: '--hl-green', edited: '--hl-blue', removed: '--hl-red' } // i18n-ok
const TINT_ID = 'sync-tint' // i18n-ok

// A card just opened from somewhere else (an event's "Open the card"): the same blue, to spot it
export const showCardTint = (card: Element) => syncTint(card, 'edited')

function syncTint(item: Element, glow: Glow) {
  // A note row: its button. A group: its header (its cards have their own background).
  const el = item.matches('li') ? item.firstElementChild : item.matches('.card-group') ? item.querySelector(':scope > .card-group-head') : item
  if (!el) return
  const color = getComputedStyle(document.documentElement).getPropertyValue(TINT_COLORS[glow])
  const own = getComputedStyle(el).boxShadow
  const shadow = (tint: string) => `inset 0 0 0 100vmax ${tint}${own === 'none' ? '' : `, ${own}`}` // i18n-ok
  const out = glow === 'removed' ? 0 : TINT.out
  const total = TINT.in + TINT.hold + out
  const frames: Keyframe[] = [
    { boxShadow: shadow('transparent') },
    { boxShadow: shadow(color), offset: TINT.in / total },
    { boxShadow: shadow(color), offset: (TINT.in + TINT.hold) / total },
  ]
  if (out) frames.push({ boxShadow: shadow('transparent') })
  return el.animate(frames, { id: TINT_ID, duration: total, easing: 'ease-out', fill: out ? 'none' : 'forwards' })
}

// What gets a closing animation, and which one
const EXITS: [string, (el: HTMLElement) => (Animation | undefined)[]][] = [
  // Windows and the image viewer: the dark background fades, the window sinks 8px
  [
    '.dialog-backdrop, .image-viewer',
    (el) => [
      play(el, [{ opacity: 1 }, { opacity: 0 }]),
      play(el.firstElementChild, [{ transform: 'none' }, { transform: SETTLE }]),
    ],
  ],
  // Menus: right-click and "▾" menus, the phone's "⋯" list, table menu (all in a .menu-backdrop),
  // the text colors. The slash menu and the note picker: COPY_EXITS.
  // (one opened over its button, .above, folds back down to it)
  ['.menu-backdrop', (el) => [play(el.firstElementChild, el.firstElementChild?.matches('.above') ? FOLD_DOWN : FOLD, TIMING.closeSmall)]],
  ['.update-box', (el) => [play(el, FOLD, TIMING.closeSmall)]], // opened by itself: no backdrop (UpdateChip.tsx)
  ['.color-popover', (el) => [play(el, el.matches('.above') ? FOLD_DOWN : FOLD, TIMING.closeSmall)]],
  ['.strip-popup-backdrop', (el) => [play(el.firstElementChild, el.firstElementChild?.matches('.downward') ? FOLD : FOLD_DOWN, TIMING.closeSmall)]],
  // Side panels (index.css): the Board glides out to the right, the sidebar to the left. PC: it
  // keeps its room meanwhile, the page takes it back at the end. Phone: over the page, the shade
  // fades.
  [
    '.board, .sidebar',
    (el) => {
      const phone = matchMedia('(max-width: 699px)').matches
      const away = `translateX(${el.matches('.board') ? 100 : -100}%)`
      const time = phone ? TIMING.closePhone : el.matches('.peek') ? TIMING.peekOut : TIMING.closeBig
      return [play(el, [{ transform: 'none' }, { transform: away }], time)]
    },
  ],
  ['.backdrop', (el) => [play(el, [{ opacity: 1 }, { opacity: 0 }], TIMING.closePhone)]],
  // Due reminder cards (and "N reminders · Mark all done"): back out past the window's right edge;
  // the last one leaves with its box. .drag-card: a card that can be dragged aside (the 📱 list's;
  // one dragged out is already .closing)
  [
    '.reminder-alert, .reminder-alerts-head, .drag-card',
    (el) => [play(el, [{ transform: 'none' }, { transform: 'translateX(calc(100% + 16px))' }])],
  ],
  ['.reminder-alerts', (el) => [play(el, [{ transform: 'none' }, { transform: 'translateX(100%)' }])]],
  // A video's hover card (GrownCard, VideoHoverCard.tsx): shrinks back into its row, from the size it
  // had, and the moment on its picture fades
  [
    '.video-grown',
    (el) => {
      const back = (one: HTMLElement, name: string) => play(one, [{ [name]: one.style.getPropertyValue(`${name}-from`) || 1 }, { [name]: 0 }], TIMING.closeSmall)
      return [back(el, '--grow'), ...[...el.querySelectorAll<HTMLElement>('.video-moment')].map((moment) => back(moment, '--shown'))]
    },
  ],
]

// What gets emptied as it's removed, so the watcher would animate an empty box: closeCopy()
// animates a copy instead, made just before closing
const COPY_EXITS: typeof EXITS = [
  // The slash menu and the note picker (Tiptap empties them first)
  ['.slash-menu-popup', (el) => [play(el.firstElementChild, FOLD, TIMING.closeSmall)]],
  // A Board group's cards, when it folds (their text editors are taken out)
  ['.card-group-cards', (el) => [play(el, heightFrames(el).reverse(), TIMING.closeSmall)]],
]

const SECTION_CONTENT = '[data-type="detailsContent"]'
const born = new WeakMap<Element, number>() // when each section's content was created

// Call just before opening a note section to jump to something in it: it opens at once. While it
// grew, the page was too short to stay scrolled that far, and what was jumped to left the screen.
export function openAtOnce(section: Element) {
  section.querySelectorAll(SECTION_CONTENT).forEach((el) => born.set(el, performance.now()))
}

// How far each list is scrolled: taking an element out of the page puts its lists back at the top,
// so a closing one gets its places back (animateOut)
const scrolled = new WeakMap<Element, { top: number; left: number }>()

// Started once (main.tsx)
export function startClosingAnimations() {
  document.addEventListener(
    'scroll',
    ({ target }) => target instanceof Element && scrolled.set(target, { top: target.scrollTop, left: target.scrollLeft }),
    { capture: true, passive: true },
  )

  new MutationObserver((records) => {
    if (!animationsOn()) return
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        if (node.matches(SECTION_CONTENT)) born.set(node, performance.now())
        node.querySelectorAll(SECTION_CONTENT).forEach((el) => born.set(el, performance.now()))
      }
      for (const node of record.removedNodes) {
        // Still in the page: it was only moved (a list that reorders), not removed
        if (!(node instanceof HTMLElement) || node.isConnected || node.classList.contains('closing')) continue
        const exit = EXITS.find(([selector]) => node.matches(selector))
        const parent = record.target
        if (!exit || !parent.isConnected) continue
        // A side panel that crashed, or drawn anew after that (CrashPanel): swapped, not closed
        const panel = ['.board', '.sidebar'].find((one) => node.matches(one))
        if (panel && [...parent.childNodes].some((el) => el instanceof Element && el.matches(`${panel}:not(.closing)`))) continue
        const next = record.nextSibling?.parentNode === parent ? record.nextSibling : null
        animateOut(node, parent, next, exit[1])
      }
    }
  }).observe(document.body, { childList: true, subtree: true })

  // Note sections (Tiptap Details): opening or closing one switches its content's "hidden".
  // Not for a section just created (a section dragged elsewhere is re-created, then reopened).
  new MutationObserver((records) => {
    if (!animationsOn()) return
    const changed = new Set(records.map((record) => record.target as HTMLElement))
    for (const el of changed) {
      if (!el.matches(SECTION_CONTENT) || performance.now() - (born.get(el) ?? 0) < 300) continue
      if (el.hidden) shrinkShut(el)
      else growOpen(el)
    }
  }).observe(document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true })
}

function animateOut(node: HTMLElement, parent: Node, next: Node | null, exit: (el: HTMLElement) => (Animation | undefined)[]) {
  node.classList.add('closing')
  node.inert = true
  parent.insertBefore(node, next)
  for (const el of [node, ...node.querySelectorAll('*')]) {
    const place = scrolled.get(el)
    if (place) el.scrollTo({ ...place, behavior: 'instant' })
  }
  Promise.all(exit(node).map((animation) => animation?.finished)).finally(() => node.remove())
}

// The Board: Tiptap empties its cards' editors just before React removes it, so it slid out with
// blank cards. This runs before that: copies of the texts take their place.
export function useKeepTexts(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    return () => {
      if (!el || !animationsOn()) return
      const texts = [...el.querySelectorAll('.card-editor')].map((box) => [box, box.cloneNode(true)] as const)
      queueMicrotask(() => {
        // Not empty: still in use (React's test run in development)
        for (const [box, copy] of texts) if (!box.hasChildNodes()) box.append(...copy.childNodes)
      })
    }
  }, [])
}

// For COPY_EXITS: call just before closing it; a copy plays the closing animation in its place
// and the real one is hidden until it's removed
export function closeCopy(el: HTMLElement | null | undefined) {
  const exit = el && COPY_EXITS.find(([selector]) => el.matches(selector))
  if (!el || !exit || !el.parentNode || !animationsOn()) return
  const copy = el.cloneNode(true) as HTMLElement
  el.classList.add('closing')
  el.style.display = 'none'
  animateOut(copy, el.parentNode, el, exit[1])
}
