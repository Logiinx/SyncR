import { forwardRef, useEffect, useImperativeHandle, useState } from 'react'
import { t, textKey, type TextKey } from './i18n'
import { Extension, ReactRenderer, type ChainedCommands, type Editor } from '@tiptap/react'
import { PluginKey } from '@tiptap/pm/state'
import { Suggestion, exitSuggestion, type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion'
import {
  FoldVertical,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  SquareCode,
  Table,
  TextQuote,
  type LucideIcon,
} from 'lucide-react'
import { currentZoom } from './appearance'
import { closeCopy } from './animations'
import { outOfTitle } from './dragSections'
import { pushBack } from './backStack'

// Type "/" at the start of a line or after a space: a menu to insert a block. Typing more
// filters it ("/tab" → Table), ↑ ↓ choose, Enter inserts, Esc closes. Not inside code.

interface SlashItem {
  title: TextKey
  keywords: TextKey // other words that find it
  icon: LucideIcon
  run: (chain: ChainedCommands) => ChainedCommands
}

const ITEMS: SlashItem[] = [
  { title: textKey('Section'), keywords: textKey('details fold collapse toggle'), icon: FoldVertical, run: (c) => c.setDetails() },
  { title: textKey('Code block'), keywords: textKey('code pre snippet'), icon: SquareCode, run: (c) => c.setCodeBlock() },
  { title: textKey('Checklist'), keywords: textKey('todo task checkbox'), icon: ListTodo, run: (c) => c.toggleTaskList() },
  { title: textKey('Bullet list'), keywords: textKey('unordered list ul'), icon: List, run: (c) => c.toggleBulletList() },
  { title: textKey('Numbered list'), keywords: textKey('ordered list ol'), icon: ListOrdered, run: (c) => c.toggleOrderedList() },
  {
    title: textKey('Table'),
    keywords: textKey('grid columns rows'),
    icon: Table,
    run: (c) => c.command(outOfTitle).insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  },
  { title: textKey('Heading 1'), keywords: textKey('title h1 big'), icon: Heading1, run: (c) => c.setHeading({ level: 1 }) },
  { title: textKey('Heading 2'), keywords: textKey('subtitle h2'), icon: Heading2, run: (c) => c.setHeading({ level: 2 }) },
  { title: textKey('Heading 3'), keywords: textKey('h3'), icon: Heading3, run: (c) => c.setHeading({ level: 3 }) },
  { title: textKey('Quote'), keywords: textKey('blockquote citation'), icon: TextQuote, run: (c) => c.setBlockquote() },
  { title: textKey('Divider'), keywords: textKey('horizontal rule line separator hr'), icon: Minus, run: (c) => c.command(outOfTitle).setHorizontalRule() },
]

// So "separateur" also finds "Séparateur"
const plainLetters = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

// Only what fits at the cursor (e.g. no Quote inside a list item): editor.can() tries the
// command without changing anything
function filterItems(query: string, editor: Editor) {
  const q = plainLetters(query)
  return ITEMS.filter(
    (item) => plainLetters(`${t(item.title)} ${t(item.keywords)}`).includes(q) && item.run(editor.can().chain()).run(),
  )
}

// Shows a "/" or "[[" popup under the cursor, or over it when it doesn't fit below. Placed
// here, not by the plugin: with the app scale (CSS zoom) its numbers came out scaled twice
// and the popup landed off the window. Screen pixels are divided by the scale. Fixed, so it
// never makes the page longer. The plugin calls this again on scroll, resize, new items.
export function mountPopup(props: SuggestionProps<any, any>, element: HTMLElement) {
  element.style.visibility = 'hidden' // until placed
  return props.mount(element, {
    onPosition: () => {
      const cursor = props.clientRect?.()
      if (!cursor) return
      const box = element.getBoundingClientRect()
      const gap = 4
      // Not over the toolbar when it sits above a phone's keyboard (Toolbar.tsx)
      const bottom = document.querySelector('.toolbar.typing')?.getBoundingClientRect().top ?? innerHeight
      const below = bottom - cursor.bottom - gap
      const above = cursor.top - gap
      const top = box.height <= below || below >= above ? cursor.bottom + gap : cursor.top - gap - box.height
      const left = Math.max(0, Math.min(cursor.left, innerWidth - box.width - gap))
      const zoom = currentZoom()
      Object.assign(element.style, { left: `${left / zoom}px`, top: `${top / zoom}px`, visibility: '' })
    },
  })
}

// Back (phone gesture, mouse button: backStack.ts) closes a "/" or "[[" popup, like Escape.
// Only while it lists something: with no match it's empty and unseen, and Back would seem to
// do nothing.
export function popupBack(key: PluginKey) {
  let remove: (() => void) | undefined
  return {
    update(props: SuggestionProps<any, any>) {
      const shows = props.items.length > 0
      if (shows && !remove) {
        remove = pushBack(() => {
          remove = undefined
          exitSuggestion(props.editor.view, key)
        })
      } else if (!shows && remove) {
        remove()
        remove = undefined
      }
    },
    end() {
      remove?.()
      remove = undefined
    },
  }
}

export const SlashMenu = Extension.create({
  name: 'slashMenu',

  addProseMirrorPlugins() {
    const slashKey = new PluginKey('slashMenu')
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey: slashKey,
        char: '/',
        // Only after a space or at the start of a line, so "1/2" or "http://" don't open it
        allowedPrefixes: [' '],
        // allowedPrefixes only sees the text with the same formatting as the "/": after a
        // colored or bold word it thinks the "/" starts the line. Check the whole line too.
        allow: ({ state, range }) => {
          const $from = state.doc.resolve(range.from)
          if ($from.parent.type.spec.code) return false
          const before = $from.parent.textBetween(0, $from.parentOffset, undefined, ' ')
          return before === '' || /\s$/.test(before)
        },
        placement: 'bottom-start',
        items: ({ query, editor }) => filterItems(query, editor),
        // Remove the typed "/query", then insert the block
        command: ({ editor, range, props }) => {
          props.run(editor.chain().focus().deleteRange(range)).run()
        },
        render: () => {
          let component: ReactRenderer<SlashMenuHandle, SlashMenuListProps> | null = null
          let unmount: (() => void) | undefined
          const back = popupBack(slashKey)
          return {
            onStart: (props) => {
              component = new ReactRenderer(SlashMenuList, { props, editor: props.editor, className: 'slash-menu-popup' })
              unmount = mountPopup(props, component.element as HTMLElement)
              back.update(props)
            },
            onUpdate: (props) => {
              component?.updateProps(props)
              back.update(props)
            },
            onKeyDown: (props) => {
              if (props.event.key === 'Escape') return false // the plugin closes the menu
              return component?.ref?.onKeyDown(props) ?? false
            },
            onExit: () => {
              back.end()
              if (component) closeCopy(component.element as HTMLElement)
              unmount?.()
              component?.destroy()
              component = null
            },
          }
        },
      }),
    ]
  },
})

type SlashMenuListProps = SuggestionProps<SlashItem, SlashItem>

interface SlashMenuHandle {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean
}

const SlashMenuList = forwardRef<SlashMenuHandle, SlashMenuListProps>(function SlashMenuList(
  { items, command },
  ref,
) {
  const [selected, setSelected] = useState(0)
  useEffect(() => setSelected(0), [items])

  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (items.length === 0) return false // nothing matches: keys work as usual
      if (event.key === 'ArrowDown') {
        setSelected((selected + 1) % items.length)
        return true
      }
      if (event.key === 'ArrowUp') {
        setSelected((selected + items.length - 1) % items.length)
        return true
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        command(items[selected])
        return true
      }
      return false
    },
  }))

  if (items.length === 0) return null

  return (
    <div className="slash-menu" role="listbox">
      {items.map((item, index) => (
        <button
          key={item.title}
          className={index === selected ? 'selected' : ''}
          role="option"
          aria-selected={index === selected}
          // Keep the cursor (and the phone keyboard) in the note
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setSelected(index)}
          onClick={() => command(item)}
        >
          <item.icon size={16} />
          {t(item.title)}
        </button>
      ))}
    </div>
  )
})
