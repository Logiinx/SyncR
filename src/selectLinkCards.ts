import { Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection, cellAround, inSameTable } from '@tiptap/pm/tables'
import type { Node as PMNode, ResolvedPos } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { visibleTop } from './dragSections'

// Selecting link cards with the mouse (linkPreviews.ts draws them). The browser can't: a card isn't
// text, so a selection never starts on one, and one started right beside it doesn't move over it.
// - Pressed on a card (or on a folded group's line), then dragged: this selects, from that card on.
//   Without moving, it's a click, which opens it.
// - Pressed in the text: the browser selects as usual, until the mouse gets to a card. From there
//   the end of the selection is worked out here (createSelectionBetween, linkPreviews.ts).
// A card is always taken whole, as soon as the mouse is on it.

const DRAG_DISTANCE = 6 // px before a press becomes a drag (more than ProseMirror's 4, see begin)
const SCROLL_EDGE = 20 // px from the top/bottom of the page where dragging scrolls it
const SCROLL_STEP = 8 // px, each SCROLL_EVERY ms
const SCROLL_EVERY = 16
const CARDS = '.link-card, .link-group-summary'

export interface Range {
  from: number
  to: number
}

interface Press {
  onCard: boolean
  start: Range // where the selection starts: the pressed card, or a place in the text
  doc: PMNode
  x: number // where it was pressed
  y: number
  lastX: number // where the mouse is now
  lastY: number
  moves: number // mouse moves so far
  dragging: boolean // moved far enough
  reached: boolean // the mouse got to a card: the selection is worked out here
}

export class LinkCardSelector {
  view: EditorView
  rangeOf: (card: HTMLElement) => Range | null
  press: Press | null = null
  scrollTimer: number | undefined

  // rangeOf: the text a card (or a folded group's line) stands for
  constructor(view: EditorView, rangeOf: (card: HTMLElement) => Range | null) {
    this.view = view
    this.rangeOf = rangeOf
  }

  pressCard(event: MouseEvent, card: HTMLElement) {
    if (event.button !== 0 || event.shiftKey || !this.view.editable) return
    const range = this.rangeOf(card)
    if (range) this.begin(event, range, true)
  }

  // Not a double or triple click: those select by words and lines
  pressText(event: MouseEvent) {
    this.stop()
    if (event.button !== 0 || event.shiftKey || event.detail > 1 || !this.view.editable) return
    if (!this.view.dom.querySelector(CARDS)) return
    const place = this.placeAt(event.clientX, event.clientY)
    if (!place) return
    const { view } = this
    // Beside a selected card, the browser thinks it's pressed on the selection, and would drag the
    // card away: nothing is selected any more when it looks
    if (place.besideCard && !view.state.selection.empty) {
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(place.pos))))
      view.focus()
    }
    this.begin(event, { from: place.pos, to: place.pos }, false)
  }

  begin(event: MouseEvent, start: Range, onCard: boolean) {
    this.stop()
    const { clientX: x, clientY: y } = event
    this.press = { onCard, start, doc: this.view.state.doc, x, y, lastX: x, lastY: y, moves: 0, dragging: false, reached: onCard }
    // On the window, so after ProseMirror (on the document): once the mouse moved 4 px, it leaves the
    // browser's own selection alone until the button is up
    window.addEventListener('mousemove', this.onMove)
    window.addEventListener('mouseup', this.onUp)
  }

  stop() {
    this.press = null
    window.clearInterval(this.scrollTimer)
    this.scrollTimer = undefined
    window.removeEventListener('mousemove', this.onMove)
    window.removeEventListener('mouseup', this.onUp)
  }

  onMove = (event: MouseEvent) => {
    const press = this.press
    if (!press) return
    if (!(event.buttons & 1)) return this.stop() // let go outside the window
    press.lastX = event.clientX
    press.lastY = event.clientY
    press.moves++
    if (!press.dragging) {
      // Pressed in the text: at the first move, the browser looks whether it was on selected text
      // (then it drags that text). Selecting anything before that would make it think so.
      if (!press.onCard && press.moves === 1) return
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_DISTANCE) return
      press.dragging = true
      // The browser scrolls by itself only when it's the one selecting
      if (press.onCard) this.scrollTimer = window.setInterval(this.scroll, SCROLL_EVERY)
    }
    this.select()
  }

  onUp = () => {
    const press = this.press
    if (!press) return
    // A single quick move, not looked at yet (above)
    if (!press.onCard && press.moves === 1 && Math.hypot(press.lastX - press.x, press.lastY - press.y) >= DRAG_DISTANCE) {
      press.dragging = true
      this.select()
    }
    if (press.onCard && press.dragging) {
      // The click that ends a drag mustn't open the link
      const swallow = (click: Event) => {
        click.preventDefault()
        click.stopPropagation()
      }
      window.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 0)
    }
    window.removeEventListener('mousemove', this.onMove)
    window.removeEventListener('mouseup', this.onUp)
    window.clearInterval(this.scrollTimer)
    // The browser may still report its own selection for this drag: "between" answers until then
    window.setTimeout(() => this.press === press && this.stop(), 50)
  }

  scroll = () => {
    const press = this.press
    const page = this.view.dom.closest<HTMLElement>('.page, .board-cards')
    if (!press || !page) return
    const before = page.scrollTop
    if (press.lastY < visibleTop(page) + SCROLL_EDGE) page.scrollTop -= SCROLL_STEP
    else if (press.lastY > page.getBoundingClientRect().bottom - SCROLL_EDGE) page.scrollTop += SCROLL_STEP
    if (page.scrollTop !== before) this.select()
  }

  select() {
    const selection = this.current()
    const { view } = this
    if (!selection) return
    // Over several table cells, whole cells are selected: the table does it, but only for a press
    // in its text
    const [from, to] = [cellAround(selection.$anchor), cellAround(selection.$head)]
    const cells = from && to && from.pos !== to.pos && inSameTable(from, to) ? new CellSelection(from, to) : null
    if (cells && !this.press?.onCard) return
    const next = cells ?? selection
    if (!next.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(next))
    if (!view.hasFocus()) view.focus()
  }

  // The selection from where it was pressed to the mouse, or null while the browser's is right
  current(): TextSelection | null {
    const { press, view } = this
    if (!press?.dragging) return null
    if (view.isDestroyed || view.state.doc !== press.doc) return this.stop(), null // e.g. a sync
    const under = document.elementFromPoint(press.lastX, press.lastY)?.closest<HTMLElement>(CARDS)
    let end = under && view.dom.contains(under) ? this.rangeOf(under) : null
    if (end) press.reached = true
    else {
      const place = this.placeAt(press.lastX, press.lastY)
      if (!place) return null
      if (place.besideCard) press.reached = true
      end = { from: place.pos, to: place.pos }
    }
    if (!press.reached) return null
    const { start, doc } = press
    const forward = end.from >= start.from
    const [anchor, head] = forward ? [start.from, Math.max(start.to, end.to)] : [start.to, end.from]
    const selection = TextSelection.between(doc.resolve(anchor), doc.resolve(head), forward ? 1 : -1)
    return selection instanceof TextSelection ? selection : null
  }

  // ProseMirror asks what to select when the browser's selection changed
  between($anchor: ResolvedPos) {
    return this.press?.doc === $anchor.doc ? this.current() : null
  }

  // The place in the text at a point of the screen. Beside a card, the browser always answers "after
  // it", even on its left: its own box decides.
  placeAt(x: number, y: number): { pos: number; besideCard: boolean } | null {
    const { view } = this
    const box = view.dom.getBoundingClientRect()
    const inside = (value: number, from: number, to: number) => Math.min(Math.max(value, from + 1), to - 1)
    const found = view.posAtCoords({ left: inside(x, box.left, box.right), top: inside(y, box.top, box.bottom) })
    if (!found) return null
    const { doc } = view.state
    // In the margins, the browser answers with a place between two lines: the line there is meant,
    // its start on the left, its end on the right
    const $found = doc.resolve(found.pos)
    const between = !$found.parent.inlineContent
    const left = x < (box.left + box.right) / 2
    const pos = !between ? found.pos : left ? Selection.near($found, 1).from : Selection.near($found, -1).to
    for (const card of view.dom.querySelectorAll<HTMLElement>(CARDS)) {
      const range = this.rangeOf(card)
      if (!range || pos < range.from || pos > range.to) continue
      const rect = card.getBoundingClientRect()
      const before = y < rect.top || (y <= rect.bottom && x < rect.left)
      return { pos: before ? range.from : range.to, besideCard: true }
    }
    return { pos, besideCard: false }
  }
}
