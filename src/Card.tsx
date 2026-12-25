import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from './i18n'
import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from '@tiptap/react'
import { TaskItem } from '@tiptap/extension-list'
import StarterKit from '@tiptap/starter-kit'
import { Baseline, BellPlus, ChevronDown, Ellipsis, FolderInput, Heading, Palette, Pencil, Sparkles, Trash2 } from 'lucide-react'
import {
  isEmptyCard,
  registerFlush,
  saveCardContent,
  setCardDeleted,
  setCardColor,
  setCardPriority,
  updateCardTitle,
  type Card as CardData,
} from './db'
import { extensions, STARTER } from './NoteEditor'
import { ownSaves } from './ownSaves'
import { showOutsideChange } from './outsideChange'
import { colorMenuItems, tintStyle } from './cardColors'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { remindCard } from './remindMe'
import ColorPicker, { currentTextColor, pickTextColor } from './ColorPicker'
import { useFoldAnimation, useListItem } from './animations'
import { currentZoom } from './appearance'
import { linkMenu } from './linkPreviews'
import { Image, imageAt, imageMenuItems, imageSpot, type ImageSpot } from './image'
import { syncSoon } from './autoSync'

const SAVE_DELAY_MS = 500
const OWN_PRESS_MS = 1000 // editing that ends this soon after a press on the card ended because of it
// A link card and a folded link group's line (linkPreviews.ts): a click opens them, a double-click
// doesn't edit the card. Dragged with the mouse, they move the card like the rest of it (user, 2026-12-25).
const LINK_CARD_PARTS = '.link-card, .link-group-summary'

const LISTS = ['bulletList', 'orderedList', 'taskList']

// Cards made before the trailing paragraph was switched off (see below) may end with an
// empty paragraph right after a list: drop it when a card is shown or changed by sync.
// (Not while typing: leaving a list with Enter makes the same empty line, and it must stay.)
function withoutTrailingLine(content: JSONContent): JSONContent {
  const blocks = content.content ?? []
  const last = blocks[blocks.length - 1]
  const beforeLast = blocks[blocks.length - 2]
  if (last?.type === 'paragraph' && !last.content?.length && LISTS.includes(beforeLast?.type ?? '')) {
    return { ...content, content: blocks.slice(0, -1) }
  }
  return content
}

interface Props {
  card: CardData
  autoFocus: boolean // just added with "+": starts in edit mode, cursor in it
  onNewShown: () => void // it did: no longer new, or it would again each time it's drawn anew (moved into a group…)
  onDelete: () => void
  // Delete image: the card as it was before, and after (Board.tsx: Undo and Ctrl+Z)
  onImageDeleted: (before: { content: JSONContent; text: string }, after: JSONContent) => void
  onPress: (event: React.PointerEvent) => void // pressed (not while editing): may start a drag (Board.tsx)
  moveToGroupItems: () => MenuItem[] // "Move to group"'s list (Board.tsx)
}

// One card on the Board: the same editor as notes, saved shortly after you stop typing.
// Not editable until you double-click it (or right-click → Edit), so a click and drag moves it
// (Board.tsx). Clicking out of it or Escape ends editing. Checkboxes can be ticked anytime.
// Everything else is in its menu (right-click; "⋯" on the phone): Delete card (the Board offers
// Undo for a few seconds, then Ctrl+Z), priority (moves up with the other priority cards, blue
// tint), title. Right-click on a picture: only the picture's menu (Copy image, Delete image).
// Optional title (menu → Add title, or typed first on a new card): bold, centered; clicking it
// folds the text away. Emptying it removes it.
// A card with a title but no text is kept.
// Left empty when editing ends: removed silently, nothing to undo. (Left empty when the
// Board closes: the Board removes it the next time it opens.)
function Card({ card, autoFocus, onNewShown, onDelete, onImageDeleted, onPress, moveToGroupItems }: Props) {
  // Set while a save is waiting; cleared once it's done.
  const saveTimer = useRef<number | undefined>(undefined)
  // editing: as it was when the menu opened, so
  // the items don't move when pressing one ends editing ("Edit" appeared above and the click
  // landed on the wrong item)
  // link: right-clicked on a link card (its items come first, linkPreviews.ts)
  const [menu, setMenu] = useState<{
    x: number
    y: number
    editing?: boolean
    link?: ReturnType<typeof linkMenu>
    image?: { src: string; spot: ImageSpot } // right-clicked on a picture: its address ('' while it downloads), which one
  } | null>(null)
  const [editing, setEditing] = useState(autoFocus)
  const [editingTitle, setEditingTitle] = useState(false)
  const cancelTitle = useRef(false) // Escape: the title's blur doesn't save
  const newTitle = useRef(false) // the title of a card just added with "+": Enter goes on to the text
  const hasTitle = useRef(!!card.title) // for onBlur below (it keeps the first render's card)
  hasTitle.current = !!card.title
  const cardRef = useRef<HTMLDivElement>(null)
  useListItem(cardRef)

  // Empty when its editing ended by a press on the card itself (its menu: Add title, Card color…):
  // kept for now, or it would go before that press does anything. Still empty at the next press
  // elsewhere: removed.
  const pressedAt = useRef(-Infinity) // the last press on the card, its menu included
  const leftEmpty = useRef(false)
  function dropEmpty() {
    leftEmpty.current = performance.now() - pressedAt.current < OWN_PRESS_MS
    if (!leftEmpty.current) void setCardDeleted(card.id, true).then(syncSoon)
  }

  const [own] = useState(ownSaves)
  // The last save started: "save now" waits for it
  const saving = useRef<Promise<void> | undefined>(undefined)
  const save = (editor: Editor) => {
    const content = editor.getJSON()
    own.add(content)
    saving.current = saveCardContent(card.id, content, editor.getText({ blockSeparator: '\n' }))
    return saving.current
  }

  // The notes' extensions, except that checkboxes can be ticked while the card isn't being
  // edited (the editor allows it, and the "change" listener below saves it in the card).
  // No trailing paragraph: in notes it keeps a line free below a list at the end, but on a
  // card it looks like an empty line that can't be removed. Enter on an empty item ends a list.
  // Pictures always take the card's width (a size given in a note is ignored here).
  const cardExtensions = useMemo(
    () =>
      extensions.map((extension) =>
        extension.name === 'taskItem'
          ? TaskItem.configure({ nested: true, onReadOnlyChecked: () => true })
          : extension.name === 'starterKit'
            ? StarterKit.configure({ ...STARTER, trailingNode: false })
            : extension.name === 'image'
              ? Image.configure({ resizable: false })
              : extension,
      ),
    [],
  )

  const editor = useEditor({
    extensions: cardExtensions,
    content: card.content && withoutTrailingLine(card.content),
    editable: autoFocus,
    editorProps: {
      attributes: { spellcheck: 'false' },
      // Escape ends editing (unless a menu is open, like "/": then Escape closes that)
      handleKeyDown: (view, event) => {
        if (event.key !== 'Escape' || document.querySelector('.slash-menu-popup, .card-colors, .context-menu')) return false
        pressedAt.current = -Infinity
        view.dom.blur()
        return true
      },
    },
    onUpdate: ({ editor }) => {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = undefined
        save(editor)
      }, SAVE_DELAY_MS)
    },
    // Clicking out of the card (or closing the phone's keyboard): editing ends; save now, or
    // remove the card if it's empty, then sync right away (like a note: autoSync.ts)
    onBlur: ({ editor }) => {
      setEditing(false)
      editor.setEditable(false, false)
      if (editor.isEmpty && !hasTitle.current) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = undefined
        return dropEmpty()
      }
      if (saveTimer.current === undefined) return syncSoon()
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      void save(editor).then(syncSoon)
    },
  })

  // A checkbox ticked while not editing: the editor leaves the item unchanged then, so set it
  // here. The item is found from the checkbox's place on the page. (A plain listener: the
  // checkbox is made by the editor, not React, so React's onChange doesn't see it.)
  useEffect(() => {
    const element = cardRef.current
    if (!editor || !element) return
    const tick = (event: Event) => {
      const input = event.target as HTMLInputElement
      const item = input.closest('li')
      if (editor.isEditable || input.type !== 'checkbox' || !item) return
      const pos = editor.view.posAtDOM(item, 0) - 1 // just before the item
      const node = editor.state.doc.nodeAt(pos)
      if (node?.type.name !== 'taskItem') return
      editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: input.checked }))
    }
    element.addEventListener('change', tick)
    return () => element.removeEventListener('change', tick)
  }, [editor])

  // Double-click (or right-click → Edit): edit, with the cursor where you clicked
  function startEditing(at?: { left: number; top: number }) {
    if (!editor) return
    setEditing(true)
    editor.setEditable(true, false)
    const pos = at && editor.view.posAtCoords(at)?.pos
    if (pos !== undefined) editor.chain().focus().setTextSelection(pos).run()
    else editor.commands.focus('end')
  }

  // Delete image (the picture's menu): saved at once, so the Board can offer Undo and Ctrl+Z.
  // The picture was all the card had: the whole card goes instead, picture included, so Undo
  // brings both back (no blank card left behind).
  function deleteImage(spot: ImageSpot) {
    if (!editor) return
    const node = imageAt(editor, spot)
    if (!node) return // the card changed meanwhile (e.g. sync)
    const tr = editor.state.tr.delete(spot.pos, spot.pos + node.nodeSize)
    if (isEmptyCard({ ...card, content: tr.doc.toJSON() })) return onDelete()
    const before = { content: editor.getJSON(), text: editor.getText({ blockSeparator: '\n' }) }
    editor.view.dispatch(tr)
    window.clearTimeout(saveTimer.current) // the change started the usual wait: save now instead
    saveTimer.current = undefined
    void save(editor).then(syncSoon)
    onImageDeleted(before, editor.getJSON())
  }

  // A card just added with "+": cursor in its title first (Enter, Tab or ↓ go on to the text,
  // Escape drops the card). The text is editable already, so clicking it skips the title.
  // An effect, not just the starting state: the card can appear before the Board knows it's the
  // new one. (The editor's own autofocus option runs before the card is on the page.)
  useEffect(() => {
    if (!editor || !autoFocus) return
    setEditing(true)
    editor.setEditable(true, false)
    newTitle.current = true
    setEditingTitle(true)
    onNewShown()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, autoFocus])

  // The card was changed from outside (sync): show it, unless an edit is waiting or it's one of
  // this card's own saves coming back (ownSaves.ts).
  // Both compared without that empty line, so the one just made by leaving a list stays.
  useEffect(() => {
    if (!editor || !card.content || saveTimer.current !== undefined || own.isOwn(card.content)) return
    const content = withoutTrailingLine(card.content)
    if (JSON.stringify(withoutTrailingLine(editor.getJSON())) !== JSON.stringify(content)) {
      showOutsideChange(editor, card.id, content)
    }
  }, [editor, card.content])

  // Closing the Board (or deleting the card) while a save is waiting: save it now.
  // Not the place to remove an empty card: in development React runs this cleanup once right
  // after the card appears (StrictMode), which removed every new card.
  useEffect(() => {
    if (!editor) return
    return () => {
      if (saveTimer.current === undefined) return
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      save(editor)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  // Sync and the last sync before closing save this card's waiting edit first (db.ts), like a note's
  useEffect(() => {
    if (!editor) return
    return registerFlush(async () => {
      if (saveTimer.current === undefined) return saving.current?.catch(() => {})
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      await save(editor)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  useEffect(() => {
    if (!editor) return
    const onPress = (event: PointerEvent) => {
      const element = cardRef.current
      if (element?.contains(event.target as Node)) {
        pressedAt.current = performance.now()
        return
      }
      pressedAt.current = -Infinity
      // Being written in: losing the focus decides (below, and onBlur above)
      if (!leftEmpty.current || element?.contains(document.activeElement)) return
      if (editor.isEmpty && !hasTitle.current) dropEmpty()
      leftEmpty.current = false
    }
    document.addEventListener('pointerdown', onPress, true)
    return () => document.removeEventListener('pointerdown', onPress, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  // Title typed: saved when it loses focus (Enter too). Emptied: the title is removed.
  // Gives whether the card has a title now.
  function saveTitle(value: string) {
    setEditingTitle(false)
    if (cancelTitle.current) {
      cancelTitle.current = false
      return !!card.title
    }
    const title = value.trim()
    if (title === (card.title ?? '')) return !!title
    if (title) updateCardTitle(card.id, { title })
    else updateCardTitle(card.id, { title: undefined, titleAlign: undefined, folded: undefined })
    return !!title
  }

  // The new card's title loses focus, not to its text (clicked away, Escape): editing ends, and
  // the card is removed if it's still empty
  function leaveNewCard(titled: boolean) {
    if (!editor) return
    setEditing(false)
    editor.setEditable(false, false)
    if (editor.isEmpty && !titled) dropEmpty()
  }

  const folded = !!card.title && card.folded
  useFoldAnimation(!!folded, () => document.querySelector(`[data-card-id="${CSS.escape(card.id)}"] > .card-editor`))
  const className = [
    'card',
    card.priority && 'priority',
    card.color && 'colored',
    editing && 'editing',
    (card.title || editingTitle) && 'titled',
    folded && 'folded',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      className={className}
      style={tintStyle(card.color)}
      data-card-id={card.id}
      ref={cardRef}
      onPointerDown={(event) => {
        // Checkboxes, links and the buttons keep their own click (on touch, link cards too)
        const target = event.target as HTMLElement
        const onLinkCard = target.closest(LINK_CARD_PARTS)
        const free = onLinkCard ? event.pointerType === 'mouse' : !target.closest('input, label, a, button')
        if (!editing && free) onPress(event)
      }}
      onDoubleClick={(event) => {
        if (!editing && !(event.target as HTMLElement).closest(LINK_CARD_PARTS)) startEditing({ left: event.clientX, top: event.clientY })
      }}
      onContextMenu={(event) => {
        // Phone: a long press on the text is for Android's menu (copy, paste); the card's menu
        // is on the "⋯" button instead, so the two never open together
        if (window.matchMedia('(pointer: coarse)').matches) return
        event.preventDefault()
        const link = editor ? linkMenu(editor, event.target as HTMLElement, editing) : null
        const picture = editor && (event.target as HTMLElement).closest('.note-image')
        const image = picture
          ? { src: picture.querySelector('img')?.getAttribute('src') ?? '', spot: imageSpot(editor, picture) }
          : undefined
        setMenu({ x: event.clientX, y: event.clientY, editing, link, image })
      }}
    >
      {(card.title || editingTitle) && (
        <div
          className="card-title"
          title={editingTitle ? undefined : folded ? t('Unfold') : t('Fold')}
          onClick={() => !editingTitle && updateCardTitle(card.id, { folded: card.folded ? undefined : true })}
          onDoubleClick={(event) => event.stopPropagation()} // folds twice, doesn't edit the text
        >
          {card.title && <ChevronDown size={14} className="card-fold" />}
          {editingTitle ? (
            <input
              autoFocus
              defaultValue={card.title ?? ''}
              placeholder={t('Title')}
              spellCheck={false}
              onBlur={(event) => {
                const toText = !!editor && editor.view.dom.contains(event.relatedTarget as Node | null)
                const titled = saveTitle(event.currentTarget.value)
                if (!newTitle.current && !leftEmpty.current) return
                newTitle.current = false
                if (!toText) leaveNewCard(titled)
              }}
              onKeyDown={(event) => {
                if (newTitle.current && ['Enter', 'Tab', 'ArrowDown'].includes(event.key)) { // i18n-ok
                  event.preventDefault()
                  editor?.commands.focus('end') // blurs the title: saved above
                  return
                }
                if (event.key === 'Enter') event.currentTarget.blur()
                if (event.key === 'Escape') {
                  cancelTitle.current = true
                  pressedAt.current = -Infinity
                  event.currentTarget.blur()
                }
              }}
            />
          ) : (
            <span>{card.title}</span>
          )}
        </div>
      )}
      <EditorContent editor={editor} className="card-editor" />
      {/* Covers the card, so the buttons can stay in view while a long card scrolls (CSS) */}
      <div className="card-corner">
        <div className="card-buttons">
          {editing && editor && <CardColorButton editor={editor} />}
          {/* Phone only (CSS): opens the card's menu (right-click on the PC) */}
          <button
            className="card-more"
            // This card is being edited: keep editing, the menu's "Text color" needs the selection
            // or cursor (another card's "⋯" ends that editing, like any click elsewhere)
            onMouseDown={(event) => editing && event.preventDefault()}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect()
              setMenu({ x: box.left, y: box.bottom + 4, editing })
            }}
            title={t('More')}
          >
            <Ellipsis size={13} />
          </button>
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          header={menu.link?.header}
          items={menu.image ? [
            // On a picture: only the picture's items, so "Delete" can't be mistaken for the card's
            ...imageMenuItems(menu.image.src),
            { label: t('Delete image'), icon: Trash2, danger: true, onClick: () => deleteImage(menu.image!.spot) },
          ] : [
            ...(menu.link?.items ?? []),
            // Edit: phone only (on the PC a double-click edits; a double tap is unreliable)
            ...(menu.editing || !window.matchMedia('(pointer: coarse)').matches
              ? []
              : [{ label: t('Edit'), icon: Pencil, onClick: () => startEditing() }]),
            { label: card.title ? t('Edit title') : t('Add title'), icon: Heading, divider: true, onClick: () => setEditingTitle(true) },
            {
              label: t('Text color'),
              icon: Baseline,
              divider: true,
              disabled: !menu.editing || !editor,
              hint: menu.editing ? undefined : t('While editing'),
              keepFocus: true,
              submenu: { title: t('Text color'), items: editor ? textColorItems(editor) : [] },
            },
            { label: t('Card color'), icon: Palette, submenu: { title: t('Card color'), items: colorMenuItems(card.color, (color) => setCardColor(card.id, color)) } },
            {
              label: card.priority ? t('Remove priority') : t('Mark as priority'),
              icon: Sparkles,
              divider: true,
              onClick: () => setCardPriority(card.id, !card.priority),
            },
            { label: t('Move to group'), icon: FolderInput, submenu: { title: t('Move to group'), items: moveToGroupItems() } },
            { label: t('Remind me…'), icon: BellPlus, onClick: () => remindCard(card) },
            { label: t('Delete card'), icon: Trash2, danger: true, onClick: onDelete },
          ]}
        />
      )}
    </div>
  )
}

// The menu's "Text color" side list: like the card's list, but Default is the text's own color, and
// the cursor stays in the text
function textColorItems(editor: Editor) {
  return colorMenuItems(currentTextColor(editor), (color) => pickTextColor(editor, color)).map((item) => ({
    ...item,
    keepFocus: true,
    ...(item.label === t('Default') && { swatch: 'var(--text)' }),
  }))
}

const HAS_MOUSE = window.matchMedia('(hover: hover) and (pointer: fine)').matches
const NEAR = 40 // px around the color button, like the Board's edge tab (boardTab.ts)

// While editing: text colors (no highlights on cards), like the toolbar's color button in notes.
// With a mouse it's hidden until the mouse comes near it (CSS: .card-color.near). Phone: only shown
// while some text is selected, or while what you type next would be colored (so that color can be
// changed). The colors close by themselves when the cursor moves.
function CardColorButton({ editor }: { editor: Editor }) {
  const { show, cursor } = useEditorState({
    editor,
    selector: ({ editor }) => {
      const { selection, storedMarks } = editor.state
      // Stored marks = what a color just picked at the cursor will do to the next letter
      const next = storedMarks ?? selection.$from.marks()
      return {
        show: !selection.empty || next.some((mark) => mark.type.name === 'textStyle' && mark.attrs.color),
        cursor: `${selection.from}-${selection.to}`,
      }
    },
  })
  const [colors, setColors] = useState<{ right: number; top: number } | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [near, setNear] = useState(false)

  useEffect(() => {
    setColors(null)
  }, [show, cursor])

  useEffect(() => {
    if (!HAS_MOUSE) return
    let x = -1 // last mouse position (-1: outside the window)
    let y = -1
    const check = () => {
      const rect = button.current?.getBoundingClientRect()
      setNear(
        !!rect && x >= 0 && x >= rect.left - NEAR && x <= rect.right + NEAR && y >= rect.top - NEAR && y <= rect.bottom + NEAR,
      )
    }
    const onMove = (e: MouseEvent) => {
      x = e.clientX
      y = e.clientY
      check()
    }
    const onOut = (e: MouseEvent) => {
      if (e.relatedTarget) return
      x = y = -1
      check()
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseout', onOut)
    document.addEventListener('scroll', check, true) // the button can move under a still mouse
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseout', onOut)
      document.removeEventListener('scroll', check, true)
    }
  }, [])

  useEffect(() => {
    if (!colors) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement
      if (!panel.current?.contains(target) && !target.closest('.card-color')) setColors(null)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setColors(null)
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [colors])

  function toggle(button: HTMLElement) {
    if (colors) return setColors(null)
    const rect = button.getBoundingClientRect()
    const zoom = currentZoom()
    // Lined up with the button's right edge (the Board is at the window's right)
    setColors({ right: (window.innerWidth - rect.right) / zoom, top: rect.bottom / zoom + 4 })
  }

  if (!HAS_MOUSE && !show) return null
  return (
    <>
      <button
        ref={button}
        className={['card-color', near && 'near', colors && 'active'].filter(Boolean).join(' ')}
        title={t('Text color')}
        aria-label={t('Text color')}
        // Keep the selection or cursor (and the phone keyboard) in the card
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => toggle(e.currentTarget)}
      >
        <Baseline size={13} />
      </button>
      {colors && (
        <div className="color-popover card-colors" ref={panel} style={colors}>
          <ColorPicker editor={editor} onPicked={() => setColors(null)} highlights={false} />
        </div>
      )}
    </>
  )
}

export default Card
