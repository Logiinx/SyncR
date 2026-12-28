import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { t } from './i18n'
import { Trash2 } from 'lucide-react'
import { EditorContent, useEditor, wrappingInputRule, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { Blockquote } from '@tiptap/extension-blockquote'
import { HorizontalRule } from '@tiptap/extension-horizontal-rule'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import { Placeholder } from '@tiptap/extensions'
import { BulletList, TaskItem, TaskList } from '@tiptap/extension-list'
import { Link } from '@tiptap/extension-link'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import { Highlight } from '@tiptap/extension-highlight'
import { syncSoon } from './autoSync'
import { noteTitle, registerFlush, saveNoteContent, type Note } from './db'
import { addToEditor, onAddToNote } from './addToNote'
import { ownSaves } from './ownSaves'
import { showOutsideChange } from './outsideChange'
import { endSession } from './noteHistory'
import Toolbar from './Toolbar'
import ContextMenu from './ContextMenu'
import { clickedText } from './clickedText'
import { Image, imageAt, imageMenuItems, imageSizeItem, imageSpot, type ImageSpot } from './image'
import { OpenLinksOnClick } from './links'
import { LinkPreviews, linkMenu } from './linkPreviews'
import { inMoment, momentMenu, VideoMoment, VideoMoments } from './momentsCard'
import { tableExtensions } from './tables'
import { ColorRules } from './colorRules'
import { EmptyLineAbove, ListAfterBreak, ListEnter } from './lists'
import { LineBreaks } from './lineBreaks'
import { SmartTypography } from './typography'
import { CodeBlock } from './codeBlock'
import { DragSections, visibleTop } from './dragSections'
import { SlashMenu } from './slashMenu'
import { jumpToBlock, NoteLinks, PROTOCOL, takePendingJump } from './noteLinks'
import { showSyncEdits, SyncEdits } from './syncEdits'
import { takeGlow } from './syncGlow'
import { NotePicker } from './notePicker'
import { AlignPaths, TabStaysInNote } from './alignPaths'
import { jumpToSearch, takePendingSearch } from './noteSearch'
import { findState, findText, NoteFind } from './noteFind'
import FindRow, { type FindStart } from './FindRow'
import { isTouchScreen } from './useNarrow'
import TableMenu from './TableMenu'
import { svgIcon } from './svgIcons'
import { CellSelection } from '@tiptap/pm/tables'

const SAVE_DELAY_MS = 500

// A section's fold arrow: Lucide's chevron-right (as on Board cards), turned down when open
const CHEVRON = svgIcon('chevronRight', 14)

// Its parts replaced by our own below (cards start from the same: Card.tsx)
export const STARTER = { link: false, codeBlock: false, blockquote: false, bulletList: false, horizontalRule: false } as const

// Also used by the Board's cards (Card.tsx), so they edit the same way as notes
export const extensions = [
  StarterKit.configure(STARTER),
  // Typing "---" makes a divider, but not in a section's title or a video moment's words, which
  // can't hold one (dragSections.ts, momentsCard.ts)
  HorizontalRule.extend({
    addInputRules() {
      const rules = this.parent?.() ?? []
      for (const rule of rules) {
        const { handler } = rule
        rule.handler = (props) =>
          props.state.doc.resolve(props.range.from).parent.type.name === 'detailsSummary' || inMoment(props.state) ? null : handler(props)
      }
      return rules
    },
  }),
  // Typing "- " or "* " starts a bullet list; "+ " stays as typed (TipTap also takes "+")
  BulletList.extend({
    addInputRules() {
      return [wrappingInputRule({ find: /^\s*([-*])\s$/, type: this.type })]
    },
  }),
  // Typing "> " makes a quote only at the very start of a line (not after spaces, and not on
  // a line aligned under ">", where it continues the path)
  Blockquote.extend({
    addInputRules() {
      const rule = wrappingInputRule({ find: /^>\s$/, type: this.type })
      const { handler } = rule
      rule.handler = (props) =>
        props.state.doc.resolve(props.range.from).parent.attrs.alignIndent ? null : handler(props)
      return [rule]
    },
  }),
  CodeBlock,
  // Links: pasting an address makes a link (also over selected text). Clicks: see links.ts.
  // Not "inclusive": text typed right after a link doesn't become part of it.
  // syncr:note/… links point to another note (noteLinks.ts)
  Link.extend({ inclusive: () => false }).configure({
    openOnClick: false,
    protocols: [{ scheme: PROTOCOL, optionalSlashes: true }],
  }),
  NoteLinks,
  SyncEdits, // what sync changed in the open note, green for a moment
  NotePicker,
  OpenLinksOnClick,
  LinkPreviews,
  // Text color and highlighter, from a fixed palette (ColorPicker.tsx)
  TextStyle,
  Color,
  Highlight.configure({ multicolor: true }),
  ColorRules,
  ListEnter,
  ListAfterBreak,
  EmptyLineAbove,
  LineBreaks,
  AlignPaths,
  TabStaysInNote,
  SmartTypography,
  // Collapsible sections. Open/closed isn't saved, so they're always closed when a note opens.
  // Not from a video moment's words: it would cut its card in two (momentsCard.ts).
  Details.extend({
    addCommands() {
      const commands = this.parent!()
      return { ...commands, setDetails: () => (props) => !inMoment(props.state) && commands.setDetails!()(props) }
    },
  }).configure({
    persist: false,
    renderToggleButton: ({ element, isOpen }) => {
      element.innerHTML = CHEVRON
      element.setAttribute('aria-label', isOpen ? t('Close section') : t('Open section'))
    },
  }),
  DetailsSummary,
  // No "Enter on an empty last line leaves the section": Enter always adds a line inside
  DetailsContent.extend({ addKeyboardShortcuts: () => ({}) }),
  DragSections,
  SlashMenu,
  Image,
  VideoMoments,
  VideoMoment,
  // Checklists. Typing "[ ] " at the start of a line also makes one; Tab indents an item.
  TaskList,
  TaskItem.configure({ nested: true }),
  ...tableExtensions,
  Placeholder.configure({
    includeChildren: true,
    placeholder: ({ node }) => (node.type.name === 'detailsSummary' ? t('Section title') : ''),
  }),
]

// Notes only, not the Board's cards
const noteExtensions = [...extensions, NoteFind]

// Open over the note: Ctrl+F and Escape are for them
const OVER_NOTE = '.dialog, .compare, .image-viewer, .context-menu'
const FIND_MAX = 200 // characters: a longer selection isn't something to look for

// Edits one note and saves it automatically shortly after you stop typing.
function NoteEditor({ note, autoFocus }: { note: Note; autoFocus: boolean }) {
  // Set while a save is waiting; cleared once it's done.
  const saveTimer = useRef<number | undefined>(undefined)
  // The last save started: "save now" waits for it, so sync never compares an older version
  const saving = useRef<Promise<void> | undefined>(undefined)
  const [own] = useState(ownSaves)
  const save = (editor: Editor) => {
    const content = editor.getJSON()
    own.add(content)
    saving.current = saveNoteContent(note.id, content, editor.getText({ blockSeparator: '\n' }))
    return saving.current
  }
  const [imageMenu, setImageMenu] = useState<{ spot: ImageSpot; src: string; box: HTMLElement; x: number; y: number } | null>(null)
  const [tableMenu, setTableMenu] = useState<{ x: number; y: number } | null>(null)
  const [cardMenu, setCardMenu] = useState<(NonNullable<ReturnType<typeof linkMenu>> & { x: number; y: number }) | null>(null)

  const editor = useEditor({
    extensions: noteExtensions,
    content: note.content,
    autofocus: autoFocus ? 'end' : false,
    // No red spelling lines under words
    editorProps: { attributes: { spellcheck: 'false' } },
    onUpdate: ({ editor }) => {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => {
        saveTimer.current = undefined
        save(editor)
      }, SAVE_DELAY_MS)
    },
  })

  // The note was changed from outside (sync downloaded a newer version): show it.
  // Skipped while a save is waiting, because then this device's edit is the newest, and for
  // this editor's own saves coming back (ownSaves.ts).
  useEffect(() => {
    if (!editor || !note.content || saveTimer.current !== undefined || own.isOwn(note.content)) return
    const before = editor.getJSON()
    if (JSON.stringify(before) !== JSON.stringify(note.content)) {
      showOutsideChange(editor, note.id, note.content)
      // An edit from the other device: its new words glow (syncEdits.ts)
      if (takeGlow(note.id, 'edited', 'note')) showSyncEdits(editor, before)
    }
  }, [editor, note.content])

  useEffect(() => {
    if (!editor) return

    // Saves now if a save is waiting. If one is already running, waits until it's done (its
    // error goes to whoever started it).
    const saveNow = async () => {
      if (saveTimer.current === undefined) return saving.current?.catch(() => {})
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      await save(editor)
    }

    // Leaving the editor (tap elsewhere, phone keyboard closed) or the app (back button,
    // switching apps): save now, then sync right away.
    const saveAndSync = () => saveNow().then(syncSoon)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') saveAndSync()
    }
    editor.on('blur', saveAndSync)
    document.addEventListener('visibilitychange', onVisibility)
    // Sync and the last sync before closing save this editor's waiting edit first (db.ts)
    const unregister = registerFlush(saveNow)
    // Text from the quick card goes in here, not in the saved note under this editor. Asked again
    // after a save that failed, it's in already: only saved.
    const added = new Set<string>()
    const stopAdding = onAddToNote(note.id, async (id, what, saved) => {
      if (!added.has(id) && !addToEditor(editor, what, saved)) return false
      added.add(id)
      window.clearTimeout(saveTimer.current)
      saveTimer.current = undefined
      await save(editor)
      return true
    })

    return () => {
      editor.off('blur', saveAndSync)
      document.removeEventListener('visibilitychange', onVisibility)
      unregister()
      stopAdding()
      // The note is closed (tab closed, other note opened): save a waiting edit, then end its
      // editing session (a note history snapshot, noteHistory.ts)
      saveNow().then(() => endSession(note.id))
    }
  }, [editor, note.id])

  // A link to this note was followed: jump to the linked block. Waits a moment, so it comes
  // after NoteView has restored the scroll position.
  useEffect(() => {
    if (!editor) return
    editor.storage.notePicker.noteId = note.id // the [[ picker marks "this note"
    const jump = () => {
      const target = takePendingJump(note.id)
      if (target?.blockId) setTimeout(() => jumpToBlock(editor, target.blockId!))
      // Or a search result was opened (Sidebar.tsx): jump to the first match
      const query = takePendingSearch(note.id)
      if (query) setTimeout(() => jumpToSearch(editor, query))
    }
    jump()
    window.addEventListener('syncr-jump', jump)
    return () => window.removeEventListener('syncr-jump', jump)
  }, [editor, note.id])

  // Find in the note (FindRow.tsx). Looks for the selected text if there is some (inside one line),
  // from there on; else from what's on screen.
  const [find, setFind] = useState<FindStart | null>(null)
  function openFind() {
    const { from, to, $from, $to } = editor.state.selection
    const picked = $from.sameParent($to) && to - from <= FIND_MAX ? editor.state.doc.textBetween(from, to, ' ', ' ').trim() : ''
    if (picked) return setFind({ query: picked, from })
    const page = editor.view.dom.closest<HTMLElement>('.page')
    const seen = page && editor.view.posAtCoords({ left: editor.view.dom.getBoundingClientRect().left + 60, top: visibleTop(page) + 4 })
    setFind({ query: findState(editor.state).query, from: seen?.pos ?? 0 })
  }
  // PC: typing goes on in the note, the cursor right after the match that was shown. Not when
  // clicked elsewhere meanwhile, nor on a phone (its keyboard would open).
  function closeFind(backToNote = true) {
    const { matches, at } = findState(editor.state)
    let end = matches[at]?.to
    // In the address under a link card: after the link, or the card would open up for editing
    if (editor.view.dom.querySelector('.find-now.link-carded')) {
      const { from } = matches[at]
      end = from + (editor.state.doc.resolve(from).nodeAfter?.nodeSize ?? 0)
    }
    findText(editor, '')
    setFind(null)
    if (!backToNote || isTouchScreen() || !document.activeElement?.closest('.note-find')) return
    if (end !== undefined) editor.commands.setTextSelection(end)
    editor.commands.focus(undefined, { scrollIntoView: false })
  }

  // First to see the keys: closing a menu with Escape must not close the row too
  const onFindKey = useEffectEvent((e: KeyboardEvent) => {
    if (document.querySelector(OVER_NOTE)) return
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      openFind()
    } else if (e.key === 'Escape' && find && !document.querySelector('.slash-menu-popup, .color-popover')) {
      if (!(e.target as Element).closest?.('.note-column')) return // e.g. in a Board card
      e.preventDefault()
      e.stopPropagation()
      closeFind()
    }
  })
  // History opens over the note: the search ends
  const onHistory = useEffectEvent(() => find && closeFind(false))
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onFindKey(e)
    const onOpen = () => onHistory()
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('open-history', onOpen)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('open-history', onOpen)
    }
  }, [])

  // Right-click (long press on a phone) on an image: menu with "Copy image", "Size" and "Delete image". In a table:
  // the table menu. On a link card or a video's moment: its menu (linkPreviews.ts, momentsCard.ts). Elsewhere in the note, the normal
  // menu (copy, paste, spelling) stays.
  function onContextMenu(e: React.MouseEvent) {
    const target = e.target as HTMLElement
    const menu = momentMenu(editor, target, true) ?? linkMenu(editor, target, editor.isEditable)
    if (menu) {
      e.preventDefault()
      setCardMenu({ ...menu, x: e.clientX, y: e.clientY })
      return
    }
    if (target.closest('td, th')) {
      e.preventDefault()
      // The menu works on the cell under the mouse, unless several cells are selected
      if (!(editor.state.selection instanceof CellSelection)) {
        const pos = clickedText(editor.view, { left: e.clientX, top: e.clientY })
        if (pos !== undefined) editor.chain().focus().setTextSelection(pos).run()
      }
      setTableMenu({ x: e.clientX, y: e.clientY })
      return
    }
    const box = target.closest<HTMLElement>('.note-image')
    if (!box) return
    e.preventDefault()
    const src = box.querySelector('img')?.getAttribute('src') ?? ''
    setImageMenu({ spot: imageSpot(editor, box), src, box, x: e.clientX, y: e.clientY })
  }

  function deleteImage(spot: ImageSpot) {
    const node = imageAt(editor, spot)
    if (!node) return // the note changed meanwhile (e.g. sync)
    editor.chain().focus().deleteRange({ from: spot.pos, to: spot.pos + node.nodeSize }).run()
  }

  return (
    <>
      <Toolbar editor={editor} noteId={note.id} title={noteTitle(note)} conflictCopy={!!note.conflictOf} onFind={openFind} />
      {find && <FindRow editor={editor} start={find} onClose={() => closeFind()} />}
      <EditorContent editor={editor} className="editor" onContextMenu={onContextMenu} />
      {cardMenu && (
        <ContextMenu x={cardMenu.x} y={cardMenu.y} header={cardMenu.header} items={cardMenu.items} onClose={() => setCardMenu(null)} />
      )}
      {tableMenu && <TableMenu editor={editor} x={tableMenu.x} y={tableMenu.y} onClose={() => setTableMenu(null)} />}
      {imageMenu && (
        <ContextMenu
          x={imageMenu.x}
          y={imageMenu.y}
          onClose={() => setImageMenu(null)}
          items={[
            ...imageMenuItems(imageMenu.src),
            imageSizeItem(editor, imageMenu.spot, imageMenu.box),
            { label: t('Delete image'), icon: Trash2, danger: true, onClick: () => deleteImage(imageMenu.spot) },
          ]}
        />
      )}
    </>
  )
}

export default NoteEditor
