import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { currentZoom } from './appearance'

// The Video tab's lists while they load: gray shapes where the videos will be, down to the end of
// the window, in List and in Grid (user, 2026-12-24, mockup video-channel-opening.html A)
const TITLES = [72, 58, 66, 50, 62, 46] // %: like titles of different lengths

export function VideoPlaceholders({ className, leaving, onGone }: { className: string; leaving?: boolean; onGone?: () => void }) {
  const ref = useRef<HTMLUListElement>(null)
  const [count, setCount] = useState(6)
  const grid = className.includes('grid')
  useLayoutEffect(() => {
    const list = ref.current
    const row = list?.querySelector('li')?.offsetHeight
    if (!list || !row) return
    const perLine = grid ? getComputedStyle(list).gridTemplateColumns.split(' ').length : 1
    setCount(Math.ceil(window.innerHeight / currentZoom() / row) * perLine)
  }, [grid])
  return (
    <ul
      ref={ref}
      className={`${className} video-placeholders${leaving ? ' leaving' : ''}`}
      aria-hidden
      onAnimationEnd={(e) => e.target === e.currentTarget && onGone?.()}
    >
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="video-row">
          <span className="video-row-open">
            <span className="video-thumb skeleton" />
            {/* Lines as tall as the real ones; in Grid most titles take two */}
            <span className="video-text">
              {grid && <span className="video-title-shape"><span className="skeleton" style={{ width: '94%' }} /></span>}
              <span className="video-title-shape"><span className="skeleton" style={{ width: `${TITLES[i % TITLES.length]}%` }} /></span>
              <span className="video-meta">{'\u200b'}<span className="skeleton" style={{ width: grid ? '35%' : '18%' }} /></span>
            </span>
          </span>
          {/* The room of the button at the end: the picture's width depends on it */}
          <span className="video-row-action"><span /></span>
        </li>
      ))}
    </ul>
  )
}

// A list that may have to load first: its placeholders then lie over it and fade away
export function LoadedList({ className, listRef, loading, rows }: { className: string; listRef: RefObject<HTMLUListElement | null>; loading: boolean; rows: ReactNode[] }) {
  const [covered, setCovered] = useState(loading)
  if (loading && !covered) setCovered(true) // Try again
  if (covered && !loading && !rows.length) setCovered(false) // an error, or no videos: nothing to come out of them
  return (
    <div className="video-loaded-list">
      {!loading && <ul className={className} ref={listRef}>{rows}</ul>}
      {covered && <VideoPlaceholders className={className} leaving={!loading} onGone={() => setCovered(false)} />}
    </div>
  )
}
