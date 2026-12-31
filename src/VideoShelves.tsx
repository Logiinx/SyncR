import { ChevronRight } from 'lucide-react'
import { Fragment, type PointerEvent, type ReactNode } from 'react'
import { decimal, plural } from './i18n'
import { VideoChip } from './VideoChips'
import { realPicture } from './videoPicture'
import type { FeedVideo } from './video'

// Rewatch's page (user, 2026-12-31, mockup video-rewatch.html 1A): its folders shown like shelves, a
// click goes in, and the way back is written in the line over them. The rows themselves: VideoView's shelfRows.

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

// Where you are, on Rewatch's and Watched's own line (VideoView's pageLine): Rewatch › Documentaries › History,
// the last one lit, as To watch's folder buttons: a click goes there, what's dragged goes into it (folder:
// none for a playlist or Watched; videoDrag.ts)
export interface PagePlace {
  key: string
  icon: ReactNode
  name: string
  count: number
  folder?: string
  onOpen: () => void
  onMenu?: (x: number, y: number) => void
}
export function PagePath({ places }: { places: PagePlace[] }) {
  return places.map(({ key, icon, name, count, folder, onOpen, onMenu }, index) => {
    const here = index === places.length - 1
    return (
      <Fragment key={key}>
        {index > 0 && <ChevronRight size={15} className="video-chip-turn" />}
        <VideoChip
          id={key}
          lit={here}
          aria-current={here ? 'page' : undefined}
          title={`${name}\n${plural(count, '{n} video', '{n} videos')}`}
          data-drop-folder={folder}
          onClick={onOpen}
          onContextMenu={onMenu && ((e) => {
            e.preventDefault()
            onMenu(e.clientX, e.clientY)
          })}
        >
          {icon}
          <span className="video-chip-name">{name}</span>
          <span className="video-chip-count">{decimal(count, 0)}</span>
        </VideoChip>
      </Fragment>
    )
  })
}
