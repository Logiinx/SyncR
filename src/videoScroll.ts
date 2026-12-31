import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { currentZoom } from './appearance'
import { read, write } from './localState'

// The Video tab's scroll: one spot per list, kept on this PC, also after a restart (user,
// 2026-11-16). A spot is the row at the top of the page and how far it sat from there, so videos
// arriving above it or leaving don't move you; when that row is gone, the plain distance.
interface Spot {
  item: string // the row's data-item, '' when none
  offset: number // px from the page's top to the row's (the page's own px, like scrollTop)
  top: number // the page's scrollTop
}

// Screen px between two places → the page's own px: the app's scale (a zoom) makes them bigger
const pagePx = (screen: number) => screen / currentZoom()
const KEY = 'syncr.video.scroll'
const SAVE_AFTER = 300 // ms after the last scroll
// The list name of a channel's page (videoChannel.ts): opens at the top, its spot kept in memory
// only, while it's open (another tab of SyncR and back)
export const CHANNEL_LIST = 'channel' // i18n-ok
let channelSpot: Spot | undefined

// Not the months' headings (pinned: they don't tell how far the page scrolled), nor the Queue's and
// New's videos (New's are in the list the next time)
const rowsIn = (page: HTMLElement) => page.querySelectorAll<HTMLElement>('.video-list:not(.video-cards) [data-item]:not(.video-toc-head)')

function spotOf(page: HTMLElement): Spot {
  const pageTop = page.getBoundingClientRect().top
  for (const row of rowsIn(page)) {
    const box = row.getBoundingClientRect()
    if (box.bottom > pageTop) return { item: row.dataset.item ?? '', offset: pagePx(box.top - pageTop), top: page.scrollTop }
  }
  return { item: '', offset: 0, top: page.scrollTop }
}

// Where the folder buttons, or Rewatch's and Watched's own line, get pinned: the Queue over them scrolled
// away (0: none). A pixel further: the page's scroll stops on whole screen pixels, maybe just short of it.
function pinnedAt(page: HTMLElement) {
  const chips = page.querySelector<HTMLElement>('.video-chips')
  if (!chips?.parentElement) return 0
  const tops = chips.parentElement.querySelector<HTMLElement>(':scope > .video-tops')
  const start = page.scrollTop + pagePx(chips.parentElement.getBoundingClientRect().top - page.getBoundingClientRect().top) + (tops ? tops.offsetHeight + parseFloat(getComputedStyle(tops).marginBottom) : 0)
  const at = start - (parseFloat(getComputedStyle(chips).top) || 0)
  return at > 0.5 ? Math.ceil(at) + 1 : 0
}

const isPast = (page: HTMLElement) => {
  const at = pinnedAt(page)
  return at > 0 && page.scrollTop > at - 2
}

// Scrolls there even with too few videos under it: the page is made as long as that takes
function scrollPast(page: HTMLElement, top: number) {
  page.scrollTop = top
  const main = page.querySelector<HTMLElement>('.video-main')
  const column = main?.closest<HTMLElement>('.video-column')
  if (!main || !column || page.scrollTop >= top) return
  main.style.minHeight = `${page.clientHeight + top + 1 - (column.offsetHeight - main.offsetHeight)}px`
  page.scrollTop = top
}

// ready: the list's rows are there (put back only then). filter: the button picked, or Watched's
// follows filter; changing it starts the list at its top, the buttons staying where they are. So does opening
// Rewatch or Watched: with the Queue scrolled away its title stays out of sight there too, else it
// shows, unless that page's own spot is further down.
export function useListScroll(pageRef: RefObject<HTMLElement | null>, list: string, ready: boolean, filter: string) {
  const shown = useRef(list) // the list the page shows
  const restoring = useRef(true) // its spot isn't back yet: nothing saved meanwhile
  const latest = useRef<{ list: string; spot: Spot } | null>(null) // measured, not saved yet
  const saveTimer = useRef(0)
  const lastFilter = useRef(filter)
  const past = useRef(false) // the Queue is scrolled away

  function save() {
    clearTimeout(saveTimer.current)
    saveTimer.current = 0
    if (!latest.current) return
    if (latest.current.list === CHANNEL_LIST) channelSpot = latest.current.spot
    else write(KEY, { ...read<Record<string, Spot>>(KEY, {}), [latest.current.list]: latest.current.spot })
    latest.current = null
  }

  // Measured as you scroll (once a frame at most), saved a moment after; and when the tab closes
  useEffect(() => {
    const page = pageRef.current
    if (!page) return
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (restoring.current) return
        past.current = isPast(page)
        latest.current = { list: shown.current, spot: spotOf(page) }
        clearTimeout(saveTimer.current)
        saveTimer.current = window.setTimeout(save, SAVE_AFTER)
      })
    }
    page.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      page.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
      save()
    }
  }, [pageRef])

  // Another list: the old one's spot saved, the new one's put back once its rows are there
  useLayoutEffect(() => {
    const page = pageRef.current
    if (!page) return
    if (shown.current !== list) {
      save()
      channelSpot = undefined
      shown.current = list
      restoring.current = true
      // Just opened: at the top from its placeholders on, before its rows are there
      if (list === CHANNEL_LIST) {
        page.scrollTop = 0
        restoring.current = false
      }
    } else if (lastFilter.current !== filter && !restoring.current) {
      page.querySelector<HTMLElement>('.video-main')?.style.removeProperty('min-height')
      if (past.current) scrollPast(page, pinnedAt(page))
      else page.scrollTop = Math.min(page.scrollTop, pinnedAt(page))
    }
    lastFilter.current = filter
    if (!restoring.current || !ready) return
    restoring.current = false
    const spot = list === CHANNEL_LIST ? channelSpot : read<Record<string, Spot>>(KEY, {})[list]
    const row = spot?.item ? [...rowsIn(page)].find((one) => one.dataset.item === spot.item) : undefined
    if (row) page.scrollTop += pagePx(row.getBoundingClientRect().top - page.getBoundingClientRect().top) - spot!.offset
    else page.scrollTop = spot?.top ?? 0
    if (list === 'rewatch' || list === 'watched') {
      const at = pinnedAt(page)
      if (page.scrollTop <= at + 1) scrollPast(page, past.current ? at : 0)
    }
    past.current = isPast(page)
  })
}
