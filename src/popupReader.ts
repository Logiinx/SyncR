import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { animationsOn, asCopy, EASE_OPEN, TIMING } from './animations'
import type { MailAlert } from './mailAlerts'
import { isPcApp } from './platform'
import type { Size } from './popupFit'
import { popupPlacer, READER_WIDTH, sendFromPopup, widestReader } from './popupWindow'

// An email opened to read in the PC's pop-up: its card (or row) becomes the email, growing from where it is
// over the others, and back (user, 2026-12-31, mockup notifications-mix.html, 4B). The window is big enough
// from the start (placeCards in popupWindow.ts): only the page moves, so nothing jumps.
//   preparing: the box is there unseen at its full size (the email's text, dark colors, width); the cards
//     stay as they are
//   ready: it has its final size: READER_WIDTH or wider for a wide email, 80% of the screen's height
//   opening, closing: the box between the card's place and its own (--grow, index.css, .mail-grown)
//   open: until Back or one of its buttons; the cards behind it are hidden
// Back: into its card again. Done, ✕, Mark as unread, trash: the card goes too, so the email folds away itself,
// in one step, as the cards close the gap (user, 2027-01-01: it became the card first, which then closed).
interface Open {
  key: string
  phase: 'preparing' | 'ready' | 'opening' | 'open' | 'closing'
  size: Size
  leaves?: boolean // closing for good, its card with it
}

// In whole screen pixels: the part of the window that exists is cut on those, half of one would lose the box's edge
const whole = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio

const HIDE_MS = 90 // the card's words go under a cover, the email's come out of it
const SHOW_MS = 200

export function useReader(mails: MailAlert[], locked: boolean, stackRef: RefObject<HTMLElement | null>, boxRef: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState<Open | null>(null)
  const now = useRef(open)
  now.current = open
  const last = useRef<MailAlert | undefined>(undefined) // still shown while it folds away, its card gone
  const alert = mails.find(({ key }) => key === open?.key) ?? (open?.leaves ? last.current : undefined)
  last.current = alert
  const phase = open?.phase
  const maxWidth = useRef(READER_WIDTH)
  const grown = useRef(0) // how far the box was when its last movement stopped
  const scrolled = useRef(0) // how far the cards were, when there are more than the screen's height
  const setPhase = (next: Open['phase']) => setOpen((one) => one && { ...one, phase: next })

  async function read(mail: MailAlert) {
    if (now.current && now.current.phase !== 'preparing') return
    const room = isPcApp() ? (await popupPlacer())(0) : { maxHeight: window.innerHeight, maxWidth: window.innerWidth }
    maxWidth.current = widestReader(room.maxWidth)
    setOpen({ key: mail.key, phase: 'preparing', size: { width: READER_WIDTH, height: whole(room.maxHeight * 0.8) } })
    if (!mail.opened) sendFromPopup({ id: mail.key, action: 'mail-opened' }) // marks it read
  }

  // The email is prepared, \`extra\` pixels wider than its box: it gets them, as far as there's room.
  // Returns the pixels given.
  function onReady(extra: number) {
    const one = now.current
    if (one?.phase !== 'preparing') return 0
    const width = Math.max(one.size.width, whole(Math.min(one.size.width + Math.ceil(extra), maxWidth.current)))
    setOpen({ ...one, phase: 'ready', size: { ...one.size, width } })
    return width - one.size.width
  }

  // Back, or a button that takes the email away (\`action\`: what it does, at once: the card folds meanwhile)
  function close(action?: () => void) {
    const from = now.current?.phase
    if (!from || from === 'closing') return
    if (animationsOn() && (from === 'open' || from === 'opening')) setOpen((one) => one && { ...one, phase: 'closing', leaves: !!action })
    else closed()
    action?.()
  }

  const closed = () => setOpen(null)

  // Locked, or its card went (Mail or its account turned off): back to the cards at once
  const gone = !!open && (locked || !alert)
  useEffect(() => {
    if (gone) closed()
  }, [gone]) // eslint-disable-line react-hooks/exhaustive-deps

  // Grows or shrinks between the card's place and its own, the words changing under a cover
  useLayoutEffect(() => {
    const [box, stack] = [boxRef.current, stackRef.current]
    if (phase === 'closing') document.scrollingElement!.scrollTop = scrolled.current // the cards are back
    if (!box || !stack || (phase !== 'opening' && phase !== 'closing')) return
    const opening = phase === 'opening'
    scrolled.current = document.scrollingElement!.scrollTop
    const page = box.firstElementChild as HTMLElement
    const above = page.childElementCount > 1
    const leaves = !opening && now.current!.leaves
    const place = leaves ? gapPlace(stack, now.current!.key, above) : cardPlace(stack, now.current!.key, above)
    for (const [name, px] of Object.entries(place)) box.style.setProperty(`--from-${name}`, `${px}px`)
    if (leaves) {
      hideCard(stack, now.current!.key)
      const fold = { duration: TIMING.refold, fill: 'forwards' } as const // as a card that goes
      const moves = [box.animate([{ '--grow': grown.current }, { '--grow': 0 }], { ...fold, easing: EASE_OPEN })]
      // Nothing but the email: gone before it's a thin line over the cards
      if (!above) moves.push(box.animate([{ opacity: 1 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }], fold))
      let stopped = false
      moves[0].finished.then(() => !stopped && closed(), () => {})
      return () => {
        stopped = true
        moves.forEach((move) => move.cancel())
      }
    }
    const picture = pictureOf(stack, place)
    const cover = document.createElement('div')
    cover.className = 'fade-cover inside' // i18n-ok
    box.append(picture, cover)
    const [goes, comes] = opening ? [picture, page] : [page, picture]
    const swap = { duration: HIDE_MS, easing: 'step-end', fill: 'forwards' } as const
    const grow = box.animate([{ '--grow': opening ? 0 : grown.current }, { '--grow': opening ? 1 : 0 }], {
      duration: opening ? TIMING.openBig : TIMING.closeBig,
      easing: EASE_OPEN,
      fill: 'forwards',
    })
    const moves = [
      grow,
      goes.animate([{ visibility: 'visible' }, { visibility: 'hidden' }], swap),
      comes.animate([{ visibility: 'hidden' }, { visibility: 'visible' }], swap),
      cover.animate([{ '--cover': 0 }, { '--cover': 1, offset: HIDE_MS / (HIDE_MS + SHOW_MS) }, { '--cover': 0 }], { duration: HIDE_MS + SHOW_MS, fill: 'forwards' }),
    ]
    let stopped = false
    grow.finished.then(() => !stopped && (opening ? setPhase('open') : closed()), () => {})
    return () => {
      stopped = true
      grown.current = Number(getComputedStyle(box).getPropertyValue('--grow'))
      moves.forEach((move) => move.cancel())
      picture.remove()
      cover.remove()
    }
  }, [phase]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    alert, // the email being prepared or read
    size: open?.size,
    phase,
    preparing: phase === 'preparing' || phase === 'ready',
    read,
    onReady,
    close,
    // Its window has room for it now
    show: () => setOpen((one) => (one?.phase === 'ready' ? { ...one, phase: animationsOn() ? 'opening' : 'open' } : one)),
    // The part of the window that must exist: the email, with the cards behind it while they can be seen.
    // None: the cards alone.
    part: () => {
      const one = now.current
      if (!one || one.phase === 'preparing') return null
      return { width: one.size.width, height: Math.max(one.size.height, stackRef.current?.offsetHeight ?? 0) }
    },
  }
}

// Where the email's card is, with the frame around it. `above`: reminders or a call show above the open
// email too: from the first of them, so they stay in place.
function cardPlace(stack: HTMLElement, key: string, above: boolean) {
  const all = stack.getBoundingClientRect()
  const card = cardOf(stack, key)
  const frame = card?.closest('.card-stack')?.getBoundingClientRect()
  if (!card || !frame) return { x: all.left, y: all.top, w: all.width, h: all.height }
  const own = card.getBoundingClientRect()
  const top = above ? all.top : card.previousElementSibling ? own.top : frame.top
  const bottom = card.nextElementSibling ? own.bottom : frame.bottom
  return { x: frame.left, y: top, w: frame.width, h: bottom - top }
}

// Where an email that goes for good folds to: the gap its card leaves, once the cards have closed it. They
// do so towards the pop-up's corner. `above`: what shows above the email stays, so the box ends around it.
function gapPlace(stack: HTMLElement, key: string, above: boolean) {
  const all = stack.getBoundingClientRect()
  const card = cardOf(stack, key)
  const frame = card?.closest('.card-stack')
  if (!card || !frame) return { x: all.left, y: all.bottom, w: all.width, h: 0 }
  const rows = frame.querySelectorAll(':scope > .drag-card.older')
  const around = frame.getBoundingClientRect()
  const newest = !card.previousElementSibling
  // The next email takes the newest one's place, so a row less either way; with the last row, its "1 older" line
  const gone = !rows.length ? around.height + parseFloat(getComputedStyle(stack).rowGap)
    : (newest ? rows[0] : card).getBoundingClientRect().height + (rows.length === 1 ? frame.querySelector('.older-head')!.getBoundingClientRect().height : 0)
  const top = newest ? around.top : card.getBoundingClientRect().top
  const { anchor } = document.documentElement.dataset
  const down = anchor === 'bottom' ? gone : anchor === 'middle' ? gone / 2 : 0
  const kept = above ? top - all.top : 0
  return { x: around.left, y: top - kept + down, w: around.width, h: kept }
}

const cardOf = (stack: HTMLElement, key: string) => stack.querySelector(`[data-mail="${CSS.escape(key)}"]`)?.closest<HTMLElement>('.drag-card')

// Its card, unseen from now on (index.css): only its room is left to close. Back if it's still there after a while.
function hideCard(stack: HTMLElement, key: string) {
  const card = cardOf(stack, key)
  if (!card) return
  card.dataset.leaving = ''
  window.setTimeout(() => delete card.dataset.leaving, 1000)
}

// The cards as they are at that place, to hold in the box while it takes over
function pictureOf(stack: HTMLElement, { x, y, w, h }: ReturnType<typeof cardPlace>) {
  const { left, top, width } = stack.getBoundingClientRect()
  const copy = stack.cloneNode(true) as HTMLElement
  asCopy(copy)
  Object.assign(copy.style, { position: 'absolute', left: `${left - x}px`, top: `${top - y}px`, width: `${width}px`, margin: '0' })
  const picture = document.createElement('div')
  picture.className = 'card-picture'
  Object.assign(picture.style, { width: `${w}px`, height: `${h}px` })
  picture.append(copy)
  return picture
}
