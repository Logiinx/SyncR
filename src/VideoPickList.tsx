import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import { useBack } from './backStack'
import { useMenuEscape } from './ContextMenu'
import { t } from './i18n'
import { placeBy } from './menuPlace'
import { searchMatches } from './video'

export interface PickLine {
  key: string
  name: string
  icon: ReactNode
  count: string
  isNew: boolean // a blue dot before its count
  onMenu: (x: number, y: number) => void // its right-click menu, in the list's place
}

// The list under the Video tab's Channels and Playlists buttons (user, 2026-12-25, mockup
// video-folder-buttons.html 3A): a menu whose lines pick what the page shows. search: a box over
// them (Enter picks the first), with what it says when nothing matches.
function VideoPickList({ under, lines, lit, search, onPick, onClose }: {
  under: DOMRect // the button's place, screen pixels
  lines: PickLine[]
  lit: string // the line shown now
  search?: { placeholder: string; none: string }
  onPick: (key: string) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [find, setFind] = useState('')
  const [, placeAgain] = useReducer((count: number) => count + 1, 0)
  useMenuEscape(onClose)
  useBack(onClose, true, box)
  useEffect(() => {
    window.addEventListener('resize', onClose) // the button moved
    return () => window.removeEventListener('resize', onClose)
  }, [onClose])
  // Its width stays the full list's while searching, so it doesn't jump at each letter
  useLayoutEffect(() => {
    if (!box.current) return
    placeBy(box.current, under, 4)
    box.current.style.minWidth = `${box.current.offsetWidth}px`
    box.current.querySelector('.lit')?.scrollIntoView({ block: 'nearest' })
    placeAgain()
  }, [under])
  const wanted = find.trim()
  const shown = lines.filter((line) => !wanted || searchMatches(wanted, [line.name]))
  return (
    <div
      className="menu-backdrop"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="context-menu video-pick-list" ref={box} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
        {search && (
          <label className="video-pick-find">
            <Search size={14} />
            <input
              value={find}
              autoFocus
              placeholder={search.placeholder}
              spellCheck={false}
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !wanted || !shown.length) return
                e.preventDefault()
                onPick(shown[0].key)
              }}
            />
          </label>
        )}
        <div className="video-pick-lines">
          {shown.map((line) => (
            <button
              key={line.key}
              className={line.key === lit ? 'lit' : ''}
              onClick={() => onPick(line.key)}
              onContextMenu={(e) => {
                e.preventDefault()
                line.onMenu(e.clientX, e.clientY)
              }}
            >
              {line.icon}
              <span className="video-pick-name" title={line.name}>{line.name}</span>
              {line.isNew && <span className="video-new-mark" title={t('New videos')} />}
              <span className="video-chip-count">{line.count}</span>
            </button>
          ))}
          {!shown.length && search && <p>{search.none}</p>}
        </div>
      </div>
    </div>
  )
}

export default VideoPickList
