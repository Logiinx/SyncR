import { Fragment, useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type PointerEvent, type ReactNode } from 'react'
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
  onMenu?: (x: number, y: number) => void // its right-click menu, in the list's place
  divider?: boolean // a line under it
  // A folder's (user, 2026-12-31, mockup video-rewatch.html 2A)
  inside?: PickLine[] // what's in it, one step to the right
  block?: string // its id, among those of its level it can be dragged between
  drop?: string // a video dragged onto it goes into this folder
  nest?: string // a folder dragged onto it goes inside this one
  onDrag?: (e: PointerEvent<HTMLElement>) => void
}

const STEP = 20 // px to the right per level

// The list under the Video tab's Channels and Playlists buttons (user, 2026-12-25, mockup
// video-folder-buttons.html 3A) and under a folder's ▾: a menu whose lines pick what the page shows.
// search: a box over them (Enter picks the first), with what it says when nothing matches.
// dropping: opened by a video dragged onto the folder (videoDrag.ts), only there to drop it on.
function VideoPickList({ under, lines, lit, search, dropping, onPick, onClose }: {
  under: DOMRect // the button's place, screen pixels
  lines: PickLine[]
  lit: string // the line shown now
  search?: { placeholder: string; none: string }
  dropping?: boolean
  onPick: (key: string) => void
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [find, setFind] = useState('')
  const [, placeAgain] = useReducer((count: number) => count + 1, 0)
  // Escape while one of its folders is dragged only puts that one back
  const onEscape = useCallback(() => {
    if (!box.current?.querySelector('.lifted')) onClose()
  }, [onClose])
  useMenuEscape(onEscape, !dropping)
  useBack(onClose, !dropping, box)
  useEffect(() => {
    if (dropping) return
    window.addEventListener('resize', onClose) // the button moved
    return () => window.removeEventListener('resize', onClose)
  }, [onClose, dropping])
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
  const lineOf = (line: PickLine, level = 0): ReactNode => {
    const button = (
      <button
        key={line.key}
        className={line.key === lit ? 'lit' : ''}
        style={level ? { paddingLeft: 8 + level * STEP } : undefined}
        data-drop-folder={line.drop}
        data-nest={line.nest}
        onClick={() => onPick(line.key)}
        onContextMenu={(e) => {
          e.preventDefault()
          line.onMenu?.(e.clientX, e.clientY)
        }}
      >
        {line.icon}
        <span className="video-pick-name" title={line.name}>{line.name}</span>
        {line.isNew && <span className="video-new-mark" title={t('New videos')} />}
        <span className="video-chip-count">{line.count}</span>
      </button>
    )
    if (line.divider) return <Fragment key={line.key}>{button}<div className="context-menu-divider" /></Fragment>
    if (!line.inside) return button
    return (
      <div
        key={line.key}
        className="video-pick-folder"
        data-block={line.block}
        onPointerDown={(e) => {
          e.stopPropagation() // not the folder around it too
          line.onDrag?.(e)
        }}
      >
        {button}
        {line.inside.map((one) => lineOf(one, level + 1))}
      </div>
    )
  }
  const list = (
    <div className={`context-menu video-pick-list${dropping ? ' dropping' : ''}`} ref={box} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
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
        {shown.map((line) => lineOf(line))}
        {!shown.length && search && <p>{search.none}</p>}
      </div>
    </div>
  )
  if (dropping) return list
  return (
    <div
      className="menu-backdrop"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      {list}
    </div>
  )
}

export default VideoPickList
