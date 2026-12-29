import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import CloseButton from './CloseButton'
import { FormGroupTitle } from './FormParts'
import Spinner from './Spinner'
import Window from './Window'
import { t } from './i18n'

export interface PickItem {
  key: string
  icon: ReactNode
  name: string
  detail: string
  title?: string // its tooltip
  side?: ReactNode // at the right end
  onPick: () => void
}

// A small window over Settings to pick one thing (an app: AddAppWindow.tsx, a channel for a
// folder: VideoFolderSorting.tsx, a game with known settings: KnownGames.tsx; mockup .claude/mockups/add-app-window.html, option B): a search box, then
// lines under group titles. A click picks and closes; once something is typed, Enter takes the
// first one. itemsFor: the groups for what's typed (empty ones aren't shown, no name: no title); null:
// still loading. inside: what was picked, shown in the same window (null: the list): a pick then keeps it
// open, Escape or a click outside goes back to the list, where it was.
export default function PickWindow({ title, placeholder, itemsFor, loading, none, noMatch, foot, className = '', inside, onClose }: {
  title: string
  placeholder: string
  itemsFor: (query: string) => { name: string; items: PickItem[] }[] | null
  loading?: string
  none: string // nothing to pick at all
  noMatch: string
  foot?: ReactNode
  className?: string
  inside?: { label: string; className: string; content: ReactNode; onBack: () => void } | null
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const scrolled = useRef(0) // the list, while what was picked is shown
  const isInside = !!inside
  useLayoutEffect(() => {
    if (!isInside && listRef.current) listRef.current.scrollTop = scrolled.current
  }, [isInside])
  useEffect(() => (isInside ? boxRef : inputRef).current?.focus({ preventScroll: true }), [isInside])

  const all = itemsFor(query)
  const groups = all?.filter((group) => group.items.length)
  const first = query.trim() ? groups?.[0]?.items[0] : undefined // what Enter takes

  function pick(item: PickItem) {
    scrolled.current = listRef.current?.scrollTop ?? 0
    item.onPick()
    if (inside === undefined) onClose()
  }

  if (inside) return <Window ref={boxRef} className={inside.className} label={inside.label} onClose={inside.onBack}>{inside.content}</Window>
  return (
    <Window
      ref={boxRef}
      className={`dialog add-app ${className}`}
      label={title}
      onClose={onClose}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <CloseButton onClick={onClose} />
      </div>
      <div className="game-search-bar">
        <Search size={15} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first) {
              e.preventDefault() // the press ends here, not on the button that gets the focus
              pick(first)
            }
            if (e.key !== 'Escape' || !query) return
            e.stopPropagation()
            setQuery('')
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          spellCheck={false}
        />
        {query && (
          <button
            className="game-search-clear"
            title={t('Clear')}
            aria-label={t('Clear')}
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
          >
            <X size={15} />
          </button>
        )}
      </div>
      <div ref={listRef} className="add-app-list">
        {!groups && (
          <p className="loading-line">
            <Spinner />
            {loading}
          </p>
        )}
        {groups?.map((group) => (
          <div key={group.name}>
            {group.name && <FormGroupTitle>{group.name}</FormGroupTitle>}
            {group.items.map((item) => (
              <button
                key={item.key}
                className={`add-app-line${item === first ? ' first' : ''}`}
                title={item.title}
                onClick={() => pick(item)}
              >
                {item.icon}
                <span className="app-rule-who">
                  <span className="app-rule-name">{item.name}</span>
                  <span className="add-app-detail">{item.detail}</span>
                </span>
                {item.side}
              </button>
            ))}
          </div>
        ))}
        {groups && !groups.length && <p>{query.trim() ? noMatch : none}</p>}
      </div>
      {foot && <div className="add-app-foot">{foot}</div>}
    </Window>
  )
}
