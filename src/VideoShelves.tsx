import { ChevronRight, Repeat } from 'lucide-react'
import { Fragment, type PointerEvent, type ReactNode } from 'react'
import { decimal, plural, t } from './i18n'
import { realPicture } from './videoPicture'
import type { FeedVideo } from './video'

// Rewatch's page (user, 2026-12-31, mockup video-rewatch.html 1A): its folders shown like shelves, a
// click goes in, and the way back is written in the bar. The rows themselves: VideoView's shelfRows.

// A folder: a tile in the grid, a row in the list, like a video's. Its picture is made of four of its
// videos (fewer than four pictures: the first one alone; none: its icon). What's dragged onto it goes in it;
// it's dragged too (onDrag: videoDrag.ts dragShelf).
export function ShelfRow({ id, name, icon, videos, onOpen, onMenu, onDrag }: {
  id: string
  name: string
  icon: ReactNode
  videos: FeedVideo[]
  onOpen: () => void
  onMenu: (x: number, y: number) => void
  onDrag: (e: PointerEvent<HTMLElement>) => void
}) {
  const pictures = [...new Set(videos.flatMap((video) => realPicture(video.thumbnail) ?? []))].slice(0, 4)
  const shown = pictures.length === 4 ? pictures : pictures.slice(0, 1)
  return (
    <li
      className="video-row video-shelf"
      data-item={`folder ${id}`} // i18n-ok
      data-drop-folder={id}
      onPointerDown={onDrag}
      onDragStart={(e) => e.preventDefault()} // the pictures' own dragging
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

// Where you are, in the bar: Rewatch › Documentaries › History, each a click away but the last. While
// something is dragged that one of them takes (dropping), they're places to drop it on (user, 2026-12-31,
// mockup video-rewatch.html 6A; videoDrag.ts). folder: none for a playlist.
export function ShelfPath({ places, dropping }: { places: { key: string; name: string; folder?: string; onOpen: () => void }[]; dropping: boolean }) {
  return (
    <nav className={`video-shelf-path${dropping ? ' dropping' : ''}`} aria-label={t('Rewatch')}>
      {places.map(({ key, name, folder, onOpen }, index) => {
        const inside = <>{index === 0 && <Repeat size={18} className="video-toc-rewatch" />}<span>{name}</span></>
        return (
          <Fragment key={key}>
            {index > 0 && <ChevronRight size={15} className="video-shelf-turn" />}
            {index < places.length - 1
              ? <button className="video-page-name" title={name} data-drop-folder={folder} onClick={onOpen}>{inside}</button>
              : <span className="video-page-name" title={name} data-drop-folder={folder} aria-current="page">{inside}</span>}
          </Fragment>
        )
      })}
    </nav>
  )
}
