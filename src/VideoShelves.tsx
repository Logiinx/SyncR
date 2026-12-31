import { ChevronRight, Repeat } from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { decimal, plural, t } from './i18n'
import { realPicture } from './videoPicture'
import type { FeedVideo } from './video'

// Rewatch's page (user, 2026-12-31, mockup video-rewatch.html 1A): its folders shown like shelves, a
// click goes in, and the way back is written in the bar. The rows themselves: VideoView's shelfRows.

// A folder: a tile in the grid, a row in the list, like a video's. Its picture is made of four of its
// videos (fewer than four pictures: the first one alone; none: its icon).
export function ShelfRow({ id, name, icon, videos, onOpen, onMenu }: {
  id: string
  name: string
  icon: ReactNode
  videos: FeedVideo[]
  onOpen: () => void
  onMenu: (x: number, y: number) => void
}) {
  const pictures = [...new Set(videos.flatMap((video) => realPicture(video.thumbnail) ?? []))].slice(0, 4)
  const shown = pictures.length === 4 ? pictures : pictures.slice(0, 1)
  return (
    <li
      className="video-row video-shelf"
      data-item={`folder ${id}`} // i18n-ok
      onContextMenu={(e) => {
        e.preventDefault()
        onMenu(e.clientX, e.clientY)
      }}
    >
      <button className="video-row-open" title={`${name}\n${plural(videos.length, '{n} video', '{n} videos')}`} onClick={onOpen}>
        <span className={`video-thumb video-cover${shown.length === 4 ? ' four' : ''}`}>
          {shown.map((picture) => (
            <img key={picture} src={picture} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
          ))}
          {!shown.length && icon}
        </span>
        <span className="video-shelf-name">
          {icon}
          <span className="video-title">{name}</span>
          <span className="video-chip-count">{decimal(videos.length, 0)}</span>
        </span>
      </button>
    </li>
  )
}

// Where you are, in the bar: Rewatch › Documentaries › History, each a click away but the last
export function ShelfPath({ places }: { places: { key: string; name: string; onOpen: () => void }[] }) {
  return (
    <nav className="video-shelf-path" aria-label={t('Rewatch')}>
      <Repeat size={18} className="video-toc-rewatch" />
      {places.map(({ key, name, onOpen }, index) => (
        <Fragment key={key}>
          {index > 0 && <ChevronRight size={15} className="video-shelf-turn" />}
          {index < places.length - 1
            ? <button className="video-page-name" title={name} onClick={onOpen}>{name}</button>
            : <span className="video-page-name" title={name} aria-current="page">{name}</span>}
        </Fragment>
      ))}
    </nav>
  )
}
