import { type ReactNode, useEffect, useRef, useState } from 'react'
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
  onPick: () => void
}

// A small window over Settings to pick one thing (an app: AddAppWindow.tsx, a channel for a folder's
// rules: VideoRulesPage.tsx; mockup .claude/mockups/add-app-window.html, option B): a search box, then
// lines under group titles. A click picks and closes; once something is typed, Enter takes the
// first one. itemsFor: the groups for what's typed (empty ones aren't shown); null: still loading.
export default function PickWindow({ title, placeholder, itemsFor, loading, none, noMatch, foot, onClose }: {
  title: string
  placeholder: string
  itemsFor: (query: string) => { name: string; items: PickItem[] }[] | null
  loading?: string
  none: string // nothing to pick at all
  noMatch: string
  foot?: ReactNode
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => inputRef.current?.focus(), [])

  const all = itemsFor(query)
  const groups = all?.filter((group) => group.items.length)
  const first = query.trim() ? groups?.[0]?.items[0] : undefined // what Enter takes

  function pick(item: PickItem) {
    item.onPick()
    onClose()
  }

  return (
    <Window
      className="dialog add-app"
      label={title}
      onClose={onClose}
      onKeyDown={(e) => e.stopPropagation()} // Escape would close Settings under it too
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
      <div className="add-app-list">
        {!groups && (
          <p className="loading-line">
            <Spinner />
            {loading}
          </p>
        )}
        {groups?.map((group) => (
          <div key={group.name}>
            <FormGroupTitle>{group.name}</FormGroupTitle>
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
