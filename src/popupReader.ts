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
//   open: until Back, Done or Mark as unread; the cards behind it are hidden
interface Open {
  key: string
  phase: 'preparing' | 'ready' | 'opening' | 'open' | 'closing'
  size: Size
}

// In whole screen pixels: the part of the window that exists is cut on those, half of one would lose the box's edge
const whole = (px: number) => Math.round(px * devicePixelRatio) / devicePixelRatio

const HIDE_MS = 90 // the card's words go under a cover, the email's come out of it
const SHOW_MS = 200

export function useReader(mails: MailAlert[], locked: boolean, stackRef: RefObject<HTMLElement | null>, boxRef: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState<Open | null>(null)
  const now = useRef(open)
  now.current = open
  const alert = mails.find(({ key }) => key === open?.key)
  const phase = open?.phase
  const maxWidth = useRef(READER_WIDTH)
  const after = useRef<(() => void) | undefined>(undefined) // once closed: the button's action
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

  // Back, Done, Mark as unread, trash (\`then\`: what the button does, once the card is back)
  function close(then?: () => void) {
    const from = now.current?.phase
    if (!from || from === 'closing') return
    after.current = then
    if (animationsOn() && (from === 'open' || from === 'opening')) setPhase('closing')
    else closed()
  }

  function closed() {
    const then = after.current
    after.current = undefined
    setOpen(null)
    then?.()
  }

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
    const place = cardPlace(stack, now.current!.key, page.childElementCount > 1)
    for (const [name, px] of Object.entries(place)) box.style.setProperty(`--from-${name}`, `${px}px`)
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
  const card = stack.querySelector(`[data-mail="${CSS.escape(key)}"]`)?.closest('.drag-card')
  const frame = card?.closest('.card-stack')?.getBoundingClientRect()
  if (!card || !frame) return { x: all.left, y: all.top, w: all.width, h: all.height }
  const own = card.getBoundingClientRect()
  const top = above ? all.top : card.previousElementSibling ? own.top : frame.top
  const bottom = card.nextElementSibling ? own.bottom : frame.bottom
  return { x: frame.left, y: top, w: frame.width, h: bottom - top }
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
