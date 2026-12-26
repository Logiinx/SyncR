import { Extension, type CommandProps } from '@tiptap/react'
import { t } from './i18n'
import { Plugin, Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorState } from '@tiptap/pm/state'
import type { Node as PMNode, ResolvedPos, Slice } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { currentZoom } from './appearance'

// Section titles: press and drag a title to move its section, with everything inside.
// A quick click only opens/closes the section; a right-click edits the title (cursor at its
// end). Enter in a title opens the section and moves into it. While the cursor is already in
// that title, it behaves like normal text (click, select). Phone: a tap only opens/closes;
// hold the title a moment, then let go without moving = edit it (cursor at its end), or move
// = drag it, so a swipe still scrolls (user, 2026-11-23). Holding drags even while editing the
// title (a tap still places the cursor). While the
// finger is down, the title is briefly not editable (CSS: not selectable), otherwise Android's
// own long press selects its words and opens the keyboard, which cancels the drag.
// The browser's own drag of selected text is blocked when the selection touches a title:
// dropping part of a title elsewhere made new, broken sections.
// Mouse over a title that isn't being edited: the section is framed (faint tint, two corner
// brackets like the app icon) and the pointer is a plain arrow (no grab hand: user, 2026-11-23),
// so moving it and editing the title look different.
// While dragging, a copy of the title follows the pointer and a blue line shows where the
// section will land: between any two blocks, also inside another section.

const DRAG_DISTANCE = 5 // px (mouse) before a press becomes a drag
const HOLD_MS = 300 // touch: hold this long before the section can be dragged
const TOUCH_SLOP = 8 // px a finger may move during the hold; more = it's a swipe (scroll)
const SCROLL_EDGE = 40 // px from the top/bottom of the page where dragging scrolls it
const SCROLL_STEP = 12 // px scrolled per pointer move near an edge
const REVEAL_SPACE = 12 // px kept free around a section just opened

// Where sections can be: in the note itself or inside another section
const CONTAINERS = new Set(['doc', 'detailsContent'])

interface Drop {
  pos: number // where the section will be inserted
  line: { top: number; left: number; width: number } // the blue line, in client pixels
}

interface Press {
  pointerId: number
  touch: boolean
  editing: boolean // the cursor was already in this title (touch only: a tap places the cursor)
  x: number
  y: number
  summary: HTMLElement // the title that was pressed
  section: HTMLElement // its section
  from: number | null // the section's position in the document, once dragging
  doc?: PMNode // the document it was found in (sync can change it during the drag)
  drop: Drop | null
  wandered?: boolean // touch: the finger left its spot while dragging (so letting go isn't "in place")
  holdTimer?: number
}

export const DragSections = Extension.create({
  name: 'dragSections',
  priority: 101, // its Enter runs before the Details extension's (a new line after the section)

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => enterInTitle(editor.view),
    }
  },

  addProseMirrorPlugins() {
    let shown: EditorView | null = null
    return [
      new Plugin({
        view: (view) => {
          shown = view
          return new SectionDragger(view)
        },
        props: { handleDOMEvents: { dragstart: blockTitleDrag, beforeinput: androidEnterInTitle }, handlePaste: pasteInTitle },
        appendTransaction: (transactions, _old, state) => {
          if (!shown || !transactions.some((tr) => tr.selectionSet) || transactions.some((tr) => tr.docChanged)) return null
          const fixed = cursorOutOfHidden(shown, state)
          return fixed ? state.tr.setSelection(fixed) : null
        },
      }),
    ]
  },
})

// In a title: open the section if it's closed, cursor on its first line
function enterInTitle(view: EditorView): boolean {
  const { $head } = view.state.selection
  if ($head.parent.type.name !== 'detailsSummary') return false
  const section = view.nodeDOM($head.before($head.depth - 1))
  if (section instanceof HTMLElement && !section.classList.contains('is-open')) toggleByHand(section)
  // Read the state again: opening may have changed it
  const tr = view.state.tr
  tr.setSelection(Selection.near(tr.doc.resolve($head.after() + 1)))
  view.dispatch(tr.scrollIntoView())
  return true
}

// On Android, ProseMirror ignores the Enter key (keyboards send it in confusing ways): the
// browser makes the new line itself and ProseMirror reads it back. In a title, the browser
// splits the section's HTML, which came back as new sections nested in it, cursor in an empty
// title (user, 2026-12-14). So in a title, the browser's new line is stopped and ours runs.
function androidEnterInTitle(view: EditorView, event: Event): boolean {
  const type = (event as InputEvent).inputType
  if (type !== 'insertParagraph' && type !== 'insertLineBreak') return false
  // Letters the keyboard just put in the title come in first
  ;(view as unknown as { domObserver: { flush(): void } }).domObserver.flush()
  if (view.state.selection.$head.parent.type.name !== 'detailsSummary') return false
  event.preventDefault()
  return enterInTitle(view)
}

// A title holds one line of text. A picture, a table, a divider or several pasted lines put in
// one used to cut the section in three, its text left in an untitled one: they go at the top of
// the section instead, which opens.

// A command to run before inserting such a thing: from a title, the cursor goes to an empty first
// line in the section; from the words of a video's moment (momentsCard.ts, plain lines too), to an
// empty line under its card. Anywhere else: nothing changes.
export function outOfTitle({ tr, view, dispatch }: CommandProps) {
  const { $from } = tr.selection
  if (!dispatch) return true
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name !== 'videoMoments') continue
    const under = $from.after(depth)
    const next = tr.doc.nodeAt(under)
    if (next?.type.name !== 'paragraph' || next.childCount) tr.insert(under, tr.doc.type.schema.nodes.paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, under + 1))
    return true
  }
  if ($from.parent.type.name !== 'detailsSummary') return true
  openSectionAt(view, $from)
  const top = $from.after() + 1
  const first = tr.doc.nodeAt(top)
  if (first?.type.name !== 'paragraph' || first.childCount) tr.insert(top, tr.doc.type.schema.nodes.paragraph.create())
  tr.setSelection(TextSelection.create(tr.doc, top + 1))
  return true
}

// Opens the section whose title the position is in
function openSectionAt(view: EditorView, $title: ResolvedPos) {
  const section = view.nodeDOM($title.before($title.depth - 1))
  if (section instanceof HTMLElement) toggleSection(section, true)
}

// Pasted in a title: the first line of text joins it, the rest goes at the top of the section
function pasteInTitle(view: EditorView, _event: ClipboardEvent, slice: Slice): boolean {
  const { $from, $to } = view.state.selection
  if ($from.parent.type.name !== 'detailsSummary' || !$from.sameParent($to)) return false
  const { content } = slice
  const first = content.firstChild
  if (!first || first.isInline || (content.childCount === 1 && first.isTextblock)) return false // one line: as usual
  const tr = view.state.tr.deleteSelection()
  const line = first.isTextblock && !first.type.spec.code
  if (line) {
    if ($from.parent.type.validContent(first.content)) tr.insert($from.pos, first.content)
    else tr.insertText(first.textBetween(0, first.content.size, ' ', ' '), $from.pos)
  }
  const top = tr.doc.resolve($from.pos).after() + 1
  const old = tr.doc.nodeAt(top)
  const empty = old?.type.name === 'paragraph' && !old.childCount // an empty first line: replaced
  tr.replaceWith(top, empty ? top + old.nodeSize : top, line ? content.cut(first.nodeSize) : content)
  try {
    tr.doc.check()
  } catch {
    return false // half a list, half a table…: the editor's own way
  }
  let end = top
  tr.mapping.maps[tr.mapping.maps.length - 1].forEach((_from, _to, _newFrom, newTo) => (end = newTo))
  openSectionAt(view, $from)
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(end), -1)).setMeta('uiEvent', 'paste').scrollIntoView())
  return true
}

// Open or close a section on screen, without focusing the editor. The arrow's own click also
// focuses it at the cursor it last had: on a phone that opened the keyboard, often with the
// cursor at the top of the note (user, 2026-11-25). What the click does in
// @tiptap/extension-details 3.31 (toggleDetailsContent), minus the focus.
export function toggleSection(section: HTMLElement, open = !section.classList.contains('is-open')) {
  if (section.classList.contains('is-open') === open) return
  section.classList.toggle('is-open', open)
  section.querySelector(':scope > button')?.setAttribute('aria-label', open ? t('Close section') : t('Open section'))
  // The content switches its "hidden" at each event
  section.querySelector(':scope > div > [data-type="detailsContent"]')?.dispatchEvent(new Event('toggleDetailsContent'))
}

// The same, by the user's own hand: a section that opens is scrolled into view
function toggleByHand(section: HTMLElement) {
  toggleSection(section)
  if (section.classList.contains('is-open')) reveal(section)
}

// Pages following a section that opens: NoteView doesn't keep them at their end meanwhile
const revealing = new WeakMap<HTMLElement, HTMLElement>()
export const isRevealing = (page: HTMLElement) => revealing.has(page)

// A section just opened: scroll just enough to read it all (user, 2026-12-21). One taller than the
// page stops with its title at the top. It grows open (animations.ts), so the page follows its
// bottom edge at each frame: a scroll set once at the start could aim past the note's end.
function reveal(section: HTMLElement) {
  const page = scrollerOf(section)
  if (!page) return
  revealing.set(page, section)
  const content = section.querySelector<HTMLElement>(':scope > div > [data-type="detailsContent"]')
  const follow = () => {
    if (revealing.get(page) !== section) return // another one was opened since
    if (section.isConnected && section.classList.contains('is-open')) {
      const zoom = currentZoom()
      const box = section.getBoundingClientRect()
      const view = page.getBoundingClientRect()
      const hidden = (box.bottom - view.bottom) / zoom + REVEAL_SPACE
      const room = (box.top - visibleTop(page)) / zoom - REVEAL_SPACE
      const by = Math.min(hidden, room)
      if (by > 0) page.scrollTop += by
      if (content?.getAnimations().length) return void requestAnimationFrame(follow)
    }
    revealing.delete(page)
    // NoteView notes where the page is now that the section has its full height
    page.dispatchEvent(new Event('scroll'))
  }
  requestAnimationFrame(follow)
}

// Where a page's content can be seen from: under what's pinned at the top of a note (the toolbar,
// then the search row: FindRow.tsx). On screen, in screen pixels.
export function visibleTop(page: HTMLElement) {
  const pinned = page.querySelector('.note-find') ?? page.querySelector('.toolbar')
  return pinned?.getBoundingClientRect().bottom ?? page.getBoundingClientRect().top
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let el = element.parentElement; el; el = el.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) return el
  }
  return null
}

// The arrow button of a section, if the event happened on it
function sectionArrow(target: EventTarget | null): HTMLButtonElement | null {
  const button = target instanceof Element ? target.closest('button') : null
  return button?.parentElement?.matches('[data-type="details"]') ? button : null
}

// The cursor never stays where it can't be seen or typed (user, 2026-11-23: on a phone it then
// jumped to the top of the note):
// - inside a folded section (folding only hides its content: persist is off, so the cursor
//   stays in it; a tap during the closing animation can land there too) → the line right after
//   the section, or the end of its title when nothing visible follows;
// - between blocks (the Details extension sends a cursor coming from above to just before the
//   title, not into it) → the nearest text forward.
// Only reads the screen for a change of cursor alone: the page still matches the document.
function cursorOutOfHidden(view: EditorView, state: EditorState): Selection | null {
  const { selection } = state
  if (!(selection instanceof TextSelection) || !selection.empty) return null
  const { $head } = selection
  const section = foldedSectionAt(view, $head)
  if (section !== null) {
    const after = Selection.near(state.doc.resolve($head.after(section)), 1)
    if (after.from > $head.pos && foldedSectionAt(view, after.$head) === null) return after
    const title = $head.node(section).firstChild!
    return TextSelection.create(state.doc, $head.start(section) + title.nodeSize - 1)
  }
  if (!$head.parent.inlineContent) return Selection.near($head, 1)
  return null
}

// Depth of the outermost folded section this position is hidden in, or null
function foldedSectionAt(view: EditorView, $pos: ResolvedPos): number | null {
  for (let depth = 1; depth <= $pos.depth; depth++) {
    if ($pos.node(depth).type.name !== 'detailsContent') continue
    const content = view.nodeDOM($pos.before(depth))
    if (content instanceof HTMLElement && content.hidden) return depth - 1
  }
  return null
}

// Native drag of selected text that touches a section title: blocked
function blockTitleDrag(view: EditorView, e: DragEvent) {
  const { from, to } = view.state.selection
  let touchesTitle = false
  view.state.doc.nodesBetween(from, to, (node) => {
    if (node.type.name === 'detailsSummary') touchesTitle = true
    return !touchesTitle
  })
  if (!touchesTitle) return false
  e.preventDefault()
  return true
}

class SectionDragger {
  view: EditorView
  wrapper: HTMLElement // the element around the editor; the line and the title copy go in it
  line: HTMLElement
  ghost: HTMLElement | null = null // copy of the title that follows the pointer
  press: Press | null = null
  hovered: HTMLElement | null = null // the framed section (mouse over its title)
  rightPress: { summary: HTMLElement; editing: boolean } | null = null // the title under the right button

  constructor(view: EditorView) {
    this.view = view
    this.wrapper = view.dom.parentElement!
    this.wrapper.classList.add('has-section-drag')

    this.line = document.createElement('div')
    this.line.className = 'section-drop-line'
    this.line.hidden = true
    this.wrapper.append(this.line)

    view.dom.addEventListener('pointerdown', this.onPointerDown)
    view.dom.addEventListener('pointermove', this.onHover)
    view.dom.addEventListener('pointerleave', this.onLeave)
    view.dom.addEventListener('contextmenu', this.onContextMenu)
    // Added once, not at each press: Chrome decides when a touch starts whether a touchmove
    // listener may block scrolling. One added later only gets moves it can't cancel.
    view.dom.addEventListener('touchmove', this.blockScroll, { passive: false })
    // A section folded or unfolded (screen only, no change to the note): its content gets
    // "hidden" right after this event, at its target, so check the cursor just after
    view.dom.addEventListener('toggleDetailsContent', this.onToggle, true)
    view.dom.addEventListener('pointerdown', this.onArrowPress, true)
    view.dom.addEventListener('click', this.onArrowClick, true)
  }

  // ---------- The arrow ----------

  // Like a title: a click or tap on the arrow only folds/unfolds. The press would focus the
  // editor and put the cursor in the title (keyboard on the phone), the arrow's own click
  // would focus it at its last cursor: both stopped. Clicks from code (.click()) still pass.
  onArrowPress = (e: PointerEvent) => {
    if (sectionArrow(e.target)) e.preventDefault()
  }

  onArrowClick = (e: MouseEvent) => {
    const arrow = sectionArrow(e.target)
    if (!arrow || !e.isTrusted) return
    e.stopPropagation()
    if ((e as PointerEvent).pointerType === 'touch') this.leaveNote()
    toggleByHand(arrow.parentElement!)
  }

  // Touch: folding a section ends the editing. Android opens the keyboard at any tap while the
  // note has the focus, which it can keep after its keyboard was closed (user, 2026-12-21)
  leaveNote() {
    if (this.view.hasFocus()) this.view.dom.blur()
  }

  // ---------- Framing the section under the mouse ----------

  // Is the cursor already in this title? Then it's being edited: plain text behaviour. Only with
  // the focus: a note just opened has its cursor at its start, so in the title when it begins with
  // a section (a tap there opened the phone's keyboard and never folded it: user, 2026-12-21).
  editingTitle(summary: HTMLElement) {
    if (!this.view.hasFocus()) return false
    const { $from } = this.view.state.selection
    return $from.parent.type.name === 'detailsSummary' && $from.start() === this.view.posAtDOM(summary, 0)
  }

  onHover = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || this.press) return
    const summary = (e.target as HTMLElement).closest<HTMLElement>('summary')
    const section = summary?.closest<HTMLElement>('[data-type="details"]') ?? null
    this.frame(summary && this.view.editable && !this.editingTitle(summary) ? section : null)
  }

  onLeave = () => this.frame(null)

  onToggle = () => {
    queueMicrotask(() => {
      if (this.view.isDestroyed) return
      const fixed = cursorOutOfHidden(this.view, this.view.state)
      if (fixed) this.view.dispatch(this.view.state.tr.setSelection(fixed))
    })
  }

  frame(section: HTMLElement | null) {
    if (section === this.hovered) return
    this.hovered?.classList.remove('section-hover')
    section?.classList.add('section-hover')
    this.hovered = section
  }

  // Called by ProseMirror after every change: the cursor may have moved into the framed title
  update() {
    const summary = this.hovered?.querySelector<HTMLElement>('summary')
    if (this.hovered && (!this.hovered.isConnected || !summary || this.editingTitle(summary))) this.frame(null)
  }

  // ---------- Pressing a title ----------

  onPointerDown = (e: PointerEvent) => {
    const summary = (e.target as HTMLElement).closest<HTMLElement>('summary')
    if (e.button === 2) this.rightPress = summary && { summary, editing: this.editingTitle(summary) }
    if (e.button !== 0 || this.press || !this.view.editable) return
    const section = summary?.closest<HTMLElement>('[data-type="details"]')
    if (!summary || !section || !this.view.dom.contains(section)) return
    const touch = e.pointerType === 'touch'
    const editing = this.editingTitle(summary)
    // Mouse, already editing this title: normal text behaviour (place the cursor, select)
    if (editing && !touch) return

    // No cursor or text selection yet: it's a click (open/close) or a drag, decided on release.
    // Touch while editing: a tap places the cursor as usual, a hold drags.
    if (!editing) e.preventDefault()
    this.press = { pointerId: e.pointerId, touch, editing, x: e.clientX, y: e.clientY, summary, section, from: null, drop: null }
    if (touch) this.press.holdTimer = window.setTimeout(() => this.startDrag(), HOLD_MS)
    window.addEventListener('pointermove', this.onPointerMove)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.cancel)
    if (touch) {
      // ProseMirror ignores changes to this attribute
      summary.contentEditable = 'false'
      window.addEventListener('contextmenu', this.blockMenu, true)
    }
  }

  onPointerMove = (e: PointerEvent) => {
    const press = this.press
    if (!press || e.pointerId !== press.pointerId) return
    if (press.from === null) {
      const distance = Math.hypot(e.clientX - press.x, e.clientY - press.y)
      if (press.touch) {
        if (distance > TOUCH_SLOP) this.cancel() // a swipe: let the page scroll
        return
      }
      if (distance < DRAG_DISTANCE) return
      this.startDrag()
      if (!this.press || this.press.from === null) return // the section was gone
    }
    if (press.touch && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TOUCH_SLOP) press.wandered = true
    this.autoScroll(e.clientY)
    this.moveGhost(e.clientY)
    if (!this.stillThere(press)) return this.cancel()
    press.drop = this.findDrop(e.clientX, e.clientY, press.from!)
    this.showLine(press.drop)
  }

  onPointerUp = (e: PointerEvent) => {
    const press = this.press
    if (!press || e.pointerId !== press.pointerId) return
    // Touch: held, then let go where it was pressed = edit the title (no right-click on a phone)
    const inPlace = press.touch && !press.wandered && Math.hypot(e.clientX - press.x, e.clientY - press.y) <= TOUCH_SLOP
    if (press.from !== null) {
      const { doc } = press
      if (!this.stillThere(press)) return this.cancel()
      if (press.doc !== doc) press.drop = this.findDrop(e.clientX, e.clientY, press.from)
    }
    if (press.from !== null && !inPlace) {
      if (press.drop) this.move(press.from, press.drop.pos, press.section.classList.contains('is-open'))
    } else if (press.from === null && !press.editing) {
      this.clickTitle(press)
    }
    const editTitle = press.from !== null && inPlace && !press.editing
    this.cancel() // first: the title must be editable again before the cursor goes in
    if (editTitle) this.editTitle(press.summary)
  }

  // A click (or tap) on a title: only open/close the section (the cursor stays; so does the focus
  // with a mouse)
  clickTitle(press: Press) {
    if (press.touch) this.leaveNote()
    toggleByHand(press.section)
  }

  // Right-click on a title: edit it. (A phone's long press never gets here: blockMenu stops it
  // while the finger is down; there, hold and let go does it.)
  // "Already editing" is checked when the button went down: the browser moves the cursor
  // into the title on that press, and on Windows this event only comes when the button is
  // released, after the editor has seen the cursor there (then the normal menu opened).
  onContextMenu = (e: MouseEvent) => {
    const summary = (e.target as HTMLElement).closest<HTMLElement>('summary')
    const press = this.rightPress
    this.rightPress = null
    const editing = press?.summary === summary ? press.editing : !!summary && this.editingTitle(summary)
    if (!summary || !this.view.editable || editing) return
    e.preventDefault()
    this.editTitle(summary)
  }

  // Edit a title: cursor at its end
  editTitle(summary: HTMLElement) {
    if (!summary.isConnected) return
    this.frame(null)
    const start = this.view.posAtDOM(summary, 0)
    const { state } = this.view
    const end = state.doc.resolve(start).end()
    this.view.focus()
    this.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, end)))
  }

  // Once dragging: the section fades, a copy of its title follows the pointer
  startDrag() {
    const press = this.press
    if (!press) return
    press.from = this.sectionPos(press.section)
    if (press.from === null) return this.cancel()
    press.doc = this.view.state.doc
    window.clearTimeout(press.holdTimer)
    this.wrapper.classList.add('dragging-section')
    this.frame(null)
    press.section.classList.add('section-lifted')

    const zoom = currentZoom()
    this.ghost = document.createElement('div')
    this.ghost.className = 'section-ghost'
    this.ghost.textContent = press.summary.textContent?.trim() || t('Section')
    this.ghost.style.left = `${(press.summary.getBoundingClientRect().left - this.wrapper.getBoundingClientRect().left) / zoom}px`
    this.ghost.style.maxWidth = `${press.section.getBoundingClientRect().width / zoom}px`
    this.wrapper.append(this.ghost)
    this.moveGhost(press.y)
  }

  moveGhost(y: number) {
    if (!this.ghost) return
    const zoom = currentZoom()
    // Centered on the pointer's height, in CSS pixels inside the zoomed page
    this.ghost.style.top = `${(y - this.wrapper.getBoundingClientRect().top) / zoom - this.ghost.offsetHeight / 2}px`
  }

  // Touch: once the section moves, the finger mustn't scroll the page or open the long-press menu
  blockScroll = (e: TouchEvent) => {
    if (this.press && this.press.from !== null) e.preventDefault()
  }

  blockMenu = (e: Event) => {
    e.preventDefault()
    e.stopPropagation()
  }

  cancel = () => {
    const press = this.press
    if (!press) return
    window.clearTimeout(press.holdTimer)
    window.removeEventListener('pointermove', this.onPointerMove)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.cancel)
    window.removeEventListener('contextmenu', this.blockMenu, true)
    if (press.touch) press.summary.removeAttribute('contenteditable')
    press.section.classList.remove('section-lifted')
    this.ghost?.remove()
    this.ghost = null
    this.line.hidden = true
    this.wrapper.classList.remove('dragging-section')
    this.press = null
  }

  // While dragging: the note changed meanwhile (sync), so the section is looked for again.
  // False: it's gone, or was written anew.
  stillThere(press: Press) {
    if (press.doc === this.view.state.doc) return true
    press.doc = this.view.state.doc
    press.from = this.sectionPos(press.section)
    return press.from !== null
  }

  // Position of the section node in the document (null if it's gone)
  sectionPos(section: HTMLElement): number | null {
    if (!section.isConnected) return null
    const $inside = this.view.state.doc.resolve(this.view.posAtDOM(section, 0))
    for (let d = $inside.depth; d > 0; d--) {
      const pos = $inside.before(d)
      if (this.view.nodeDOM(pos) === section) return pos
    }
    return null
  }

  // ---------- Where it lands ----------

  // The block under the pointer whose parent can hold a section; drop above or below it,
  // depending on which half the pointer is in. Not inside the dragged section itself.
  findDrop(x: number, y: number, from: number): Drop | null {
    const { view } = this
    const editorRect = view.dom.getBoundingClientRect()
    // Pointer left/right of the text: look at the text column at the same height
    const left = Math.min(Math.max(x, editorRect.left + 40), editorRect.right - 40)
    const hit = view.posAtCoords({ left, top: y })
    if (!hit) return null
    const doc = view.state.doc
    const node = doc.nodeAt(from)!
    const $pos = doc.resolve(hit.pos)
    for (let d = $pos.depth; d > 0; d--) {
      if (!CONTAINERS.has($pos.node(d - 1).type.name)) continue
      const blockPos = $pos.before(d)
      const block = $pos.node(d)
      const dom = view.nodeDOM(blockPos) as HTMLElement | null
      if (!dom) return null
      const rect = dom.getBoundingClientRect()
      const before = y < rect.top + rect.height / 2
      const pos = before ? blockPos : blockPos + block.nodeSize
      // Inside (or right at the edges of) the dragged section: no move
      if (pos >= from && pos <= from + node.nodeSize) return null
      return { pos, line: { top: before ? rect.top : rect.bottom, left: rect.left, width: rect.width } }
    }
    return null
  }

  showLine(drop: Drop | null) {
    this.line.hidden = !drop
    if (!drop) return
    const zoom = currentZoom()
    const wrapperRect = this.wrapper.getBoundingClientRect()
    this.line.style.top = `${(drop.line.top - wrapperRect.top) / zoom}px`
    this.line.style.left = `${(drop.line.left - wrapperRect.left) / zoom}px`
    this.line.style.width = `${drop.line.width / zoom}px`
  }

  // Near the top/bottom of the page, scroll it so long notes can be crossed
  autoScroll(y: number) {
    const page = this.wrapper.closest('.page')
    if (!page) return
    const rect = page.getBoundingClientRect()
    if (y < rect.top + SCROLL_EDGE) page.scrollTop -= SCROLL_STEP
    else if (y > rect.bottom - SCROLL_EDGE) page.scrollTop += SCROLL_STEP
  }

  // One step, so one Ctrl+Z puts it back. The cursor stays where it was before the drag
  // (if it was inside the moved section, it moves with it). An open section stays open.
  move(from: number, to: number, wasOpen: boolean) {
    const { view } = this
    const node = view.state.doc.nodeAt(from)
    if (!node) return
    const { anchor, head } = view.state.selection
    const end = from + node.nodeSize
    const cursorInside = anchor > from && anchor < end && head > from && head < end
    // Outside the section, the transaction maps the cursor along
    const tr = view.state.tr.delete(from, end)
    const insertAt = tr.mapping.map(to)
    view.dispatch(tr.insert(insertAt, node))

    // Open/closed isn't part of the document, so the moved copy is drawn closed: reopen it
    const dom = view.nodeDOM(insertAt)
    if (wasOpen && dom instanceof HTMLElement) toggleSection(dom, true)
    // Then the cursor can go back inside (Details keeps it out of closed sections)
    if (cursorInside) {
      const shift = insertAt - from
      const { doc } = view.state
      view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor + shift), doc.resolve(head + shift))))
    }
  }

  destroy() {
    this.cancel()
    this.line.remove()
    this.frame(null)
    this.view.dom.removeEventListener('pointerdown', this.onPointerDown)
    this.view.dom.removeEventListener('pointermove', this.onHover)
    this.view.dom.removeEventListener('pointerleave', this.onLeave)
    this.view.dom.removeEventListener('contextmenu', this.onContextMenu)
    this.view.dom.removeEventListener('touchmove', this.blockScroll)
    this.view.dom.removeEventListener('toggleDetailsContent', this.onToggle, true)
    this.view.dom.removeEventListener('pointerdown', this.onArrowPress, true)
    this.view.dom.removeEventListener('click', this.onArrowClick, true)
    this.wrapper.classList.remove('has-section-drag', 'dragging-section')
  }
}
