import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { ArrowDownUp, CalendarClock, CalendarDays, Check, CheckCheck, ChevronDown, ChevronsRight, Ellipsis, Eraser, ExternalLink, Folder, FolderInput, FolderOutput, FolderPlus, Inbox, Layers, LayoutGrid, List as ListIcon, ListOrdered, ListStart, ListPlus, ListVideo, ListX, Music, Pencil, Play, Plus, RefreshCw, Repeat, RotateCcw, Search, Settings, Trash2, Undo2, UserPlus, Users, WandSparkles, X } from 'lucide-react'
import { animationsOn, useListItems, usePage } from './animations'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { FillSwitch } from './tabLines'
import { CountBadge } from './CountBadge'
import { type VideoFolder, type VideoFollow, type VideoPlaylist } from './db'
import { dayTime, lastWatchedText, nearDay, shortDate, twitchDeletionText } from './dates'
import Dialog from './Dialog'
import { decimal, plural, t } from './i18n'
import { openLink } from './links'
import { useLocalState } from './localState'
import { useListScroll } from './videoScroll'
import { TipBox, useHoverTip } from './InfoTip'
import { LIST_PIECES, useCardPieces, VIDEO_PIECES, type CardPiece } from './videoCards'
import Spinner from './Spinner'
import { byChannel, channelKey, checkVideosNow, clearFresh, clearWatched, followOf, isRecent, markAllWatched, markOpened, searchMatches, setFollowStartSkip, setWatched, startOver, useChecking, useVideoFeed, type FeedVideo } from './video'
import { AddPlaylistDialog, AddVideosDialog, FollowDialog, FollowsWindow, SkippedList, type AddedVideos } from './VideoFollows'
import { openSettings } from './openSettings'
import { dragInQueue, dragPlaylist, dragFolder, dragTop, dragVideo, useQueueDrops, useVideoLifted } from './videoDrag'
import { ADDED, builtIn, clueOf, convertChannelFolders, createFolder, deleteFolder, editFolder, fillOldClues, FOLDER_EMOJI, folderEmoji, folderLevel, inMusic, inRewatch, MAX_LEVELS, moveFolder, moveToFolder, MUSIC, putPlacesBack, REWATCH, useBigPictures, useColumnRight, useFolderButton, useQueuePlace } from './videoFolders'
import VideoFolderWindow, { type FolderSuggestions } from './VideoFolderWindow'
import { suggestFolder, type Suggestion } from './videoSuggest'
import UndoMessage, { UNDO_MS } from './UndoMessage'
import { inOrder, saveSectionOrder, sectionColor, useSectionOrder, withLevelOrder, type SectionName } from './videoSections'
import VideoLogo, { ChannelPicture } from './VideoLogo'
import { playVideo, type UpNext } from './videoPlayer'
import { linkIn, linksIn, pasteAction, pasteActionDone, pasteLine, pasteLink, subscribePaste, type SkippedLink } from './videoPaste'
import { changePlaylist, playlistAddress, removePlaylist } from './videoPlaylists'
import { resumePosition, useResumePosition } from './videoPositions'
import { addToQueue, leaveQueue, useQueue } from './videoQueue'
import { playtimeText } from './playtimes'
import { byMonth, monthLabel } from './videoMonths'
import { VideoCardContent, VideoThumb } from './VideoHoverCard'

type List = 'towatch' | 'rewatch' | 'watched' | 'music'

// Videos found since the tab last showed: marked as shown right away, which gives older ones (found
// before foundAt existed) their week of "New" from now. Kept here too so the tag doesn't blink.
function useNewVideos(feed: ReturnType<typeof useVideoFeed>) {
  const [newIds, setNewIds] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const fresh = [...(feed?.toWatch ?? []), ...(feed?.rewatch ?? []), ...(feed?.watched ?? []), ...(feed?.music ?? []), ...(feed?.playlists ?? []).flatMap((list) => list.videos)].filter((video) => video.fresh).map((video) => video.id)
    if (!fresh.length) return
    void clearFresh(fresh)
    setNewIds((now) => new Set([...now, ...fresh]))
  }, [feed])
  return newIds
}

// A list button's new videos, on its corner (the Video tab's count is the sum of both)
function ListCount({ count }: { count: number }) {
  return <CountBadge count={count} title={t('New videos')} />
}

// With its time when near (user: which of several "Today" came out first). A group's row: the day
// only (with its counts it would no longer fit on a phone)
const videoDay = (video: FeedVideo) => dayTime(video.published)
const groupDay = (video: FeedVideo) => nearDay(video.published) ?? shortDate(video.published)

const CARD_DELAY = 600 // ms resting the mouse on a row before its card shows
const DELETION_SOON = 7 * 86_400_000 // "Twitch deletes it in …" only in its last week

// What the playlist row's order button does when clicked
function orderButtonTitle(playlist: VideoPlaylist) {
  if (playlist.youtubeOrder) return playlist.newestFirst ? t('Back to YouTube’s order') : t('Reverse YouTube’s order')
  return playlist.newestFirst ? t('Show the oldest first') : t('Show the newest first')
}

// Grid or list, this PC only; a switch in the bar like Games' Covers / List (user, 2026-11-19)
type ListLayout = 'list' | 'grid'
const depthStyle = (depth: number) => (depth ? { marginLeft: depth * 24 } : undefined)

// Sections (Queue, Rewatch; user 2026-11-25): a header with a colored mark, and
// what's inside indented with a thin line on the left. Rows learn their section from here, so the
// list stays one flat list (dragging moves its children). Their colors: videoSections.ts
const InSection = createContext<string | null>(null)
function useRowPlace(depth: number) {
  const section = useContext(InSection)
  if (!section) return { inSection: '', style: depthStyle(depth) }
  return { inSection: ' in-section', style: { '--depth': depth, '--section': section } as CSSProperties }
}
// What's inside a section, always wrapped (null: not in one), so rows aren't made again when it
// starts or stops being one
function Section({ color, children }: { color: string | null; children: ReactNode }) {
  return <InSection.Provider value={color}>{children}</InSection.Provider>
}

// A row that folds what's under it: a channel's videos, a folder or a playlist. Videos can be dragged
// onto it (videoDrag.ts), unless it has no drop: folder = where they go (none: out of their folder),
// channel = whose videos it takes (none: anyone's), open = what to open when they stay over it.
function FoldRow(props: {
  id: string
  drop?: { folder?: string; channel?: string; open: string }
  icon: ReactNode
  title: string
  logo?: ReactNode
  count: number
  countText?: string // instead of the number of videos
  actions?: ReactNode // buttons at the end of the row
  newest?: FeedVideo
  newCount: number
  open: boolean
  depth?: number
  onToggle?: () => void
  onMenu?: (x: number, y: number) => void
  onPointerDown?: (e: React.PointerEvent<HTMLElement>) => void // dragging the row itself (a playlist)
  heading?: string // To watch's column layout: a heading that stays pinned, never folds; its key in the column
  top?: string // at To watch's top level: its key in the order (videoDrag.ts dragTop)
  topGroup?: string // inside a block instead (the Rewatch list's folders and playlists)
  card?: ListCardContent // its card on hover; none: no card (Started)
  queueHead?: boolean // the Queue's row: videos dragged onto it join the Queue (videoDrag.ts)
  section?: string // a section's header, in that color
  empty?: boolean // a section with nothing in it: dimmed, can't open
}) {
  const { drop, icon, title, logo, count, countText, actions, newest, newCount, open, depth = 0, onToggle, onMenu, onPointerDown, card } = props
  const rowRef = useRef<HTMLLIElement>(null)
  const hover = useHoverTip(CARD_DELAY)
  const shows = useCardPieces()
  const withCard = !!card && LIST_PIECES.some(shows)
  const place = useRowPlace(depth)
  const { section, empty, heading } = props
  const color = section && empty ? `color-mix(in srgb, ${section} 45%, var(--bg))` : section // i18n-ok
  const inner = (
    <>
      {!heading && <ChevronDown size={14} className="video-group-chevron" />}
      {icon}
      <span className="video-text">
        <span className="video-title" title={withCard && shows('listPicture') ? undefined : title}>{title}</span>
        <span className="video-meta">
          {logo}
          <span>{countText ?? plural(count, '{n} video', '{n} videos')}</span>
          {newest && <span>· {groupDay(newest)}</span>}
          {newCount > 0 && <span className="video-new">{plural(newCount, '{n} new video', '{n} new videos')}</span>}
        </span>
      </span>
    </>
  )
  return (
    <li
      ref={rowRef}
      className={`video-row video-group${heading ? ' video-toc-head' : section ? ' video-section' : place.inSection}${open ? '' : ' folded'}${empty ? ' empty' : ''}`}
      style={section ? ({ '--section': color } as CSSProperties) : place.style}
      data-item={props.id}
      data-toc={heading}
      data-depth={depth || undefined}
      data-top={props.top}
      data-top-group={props.topGroup}
      data-drop-folder={drop ? drop.folder ?? '' : undefined}
      data-drop-channel={drop ? drop.channel ?? '' : undefined}
      data-open={drop?.open ?? (props.queueHead ? props.id : undefined)}
      data-queue-head={props.queueHead ? '' : undefined}
      onPointerDown={onPointerDown}
      onContextMenu={
        onMenu &&
        ((e) => {
          e.preventDefault()
          onMenu(e.clientX, e.clientY)
        })
      }
    >
      {heading ? (
        <div className="video-row-open" {...(withCard && hover.props)}>{inner}</div>
      ) : (
        <button className="video-row-open" aria-expanded={open} onClick={empty ? undefined : onToggle} {...(withCard && hover.props)}>{inner}</button>
      )}
      {actions}
      {withCard && hover.open && (
        <TipBox at={rowRef} className="video-card">
          <ListCard title={title} icon={icon} shows={shows} {...card} />
        </TipBox>
      )}
    </li>
  )
}

// What a channel row's, folder's or playlist's card shows: everything inside (sub-folders and
// playlists too), how many playlists, and a picture as wide as the card (a playlist's first video)
interface ListCardContent {
  videos: FeedVideo[]
  playlists?: number
  thumbnail?: string | null
}

// A channel row's, folder's or playlist's card, shown after resting the mouse on it: its picture
// (the row's, bigger), its whole name, how many videos and how many are left to watch, the time
// they take (minus where the started ones stopped), and its latest video
function ListCard({ title, icon, shows, videos, playlists = 0, thumbnail }: ListCardContent & { title: string; icon: ReactNode; shows: (piece: CardPiece) => boolean }) {
  const left = videos.filter((video) => !video.watched && !video.gone)
  const seconds = left.reduce((sum, video) => sum + Math.max(0, video.duration - (resumePosition(video.id)?.t ?? 0)), 0)
  const latest = videos.reduce<FeedVideo | undefined>((newest, video) => (!newest || video.published > newest.published ? video : newest), undefined)
  const allLeft = videos.length > 0 && left.length === videos.length
  const counts = [
    allLeft ? plural(videos.length, '{n} video to watch', '{n} videos to watch') : plural(videos.length, '{n} video', '{n} videos'),
    allLeft || !videos.length ? '' : left.length ? plural(left.length, '{n} to watch', '{n} to watch') : t('all watched'),
    playlists ? plural(playlists, '{n} playlist', '{n} playlists') : '',
  ].filter(Boolean)
  return (
    <>
      {shows('listPicture') && (
        <>
          {thumbnail && (
            <span className="video-thumb">
              <img src={thumbnail} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />
            </span>
          )}
          <span className="video-card-head">
            {!thumbnail && icon}
            <span className="video-card-title">{title}</span>
          </span>
        </>
      )}
      {shows('listCounts') && <span className="video-card-line">{counts.join(' · ')}</span>}
      {shows('listTime') && seconds > 0 && <span className="video-card-line">{t('{time} left', { time: playtimeText(seconds) })}</span>}
      {shows('listLatest') && latest && (
        <>
          <span className="video-card-line">{t('Latest video: {day}', { day: videoDay(latest) })}</span>
          <span className="video-card-latest">{latest.title}</span>
        </>
      )}
    </>
  )
}

// A channel as a folder: its 2 or more videos, or any with sub-folders of its own, in one row
function VideoGroup({ id, channelKey: key, name, icon, platform, videos, open, newCount, onToggle, onMenu, heading }: {
  id: string
  channelKey: string
  name: string
  icon: string | null
  platform: FeedVideo['platform']
  videos: FeedVideo[]
  open: boolean
  newCount: number
  onToggle: () => void
  onMenu?: (x: number, y: number) => void
  heading?: string
}) {
  return (
    <FoldRow
      id={`group-${id}`}
      heading={heading}
      drop={{ channel: key, open: id }}
      icon={
        icon ? (
          <img className="video-follow-icon" src={icon} alt="" loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <span className="video-follow-icon" />
        )
      }
      title={name}
      logo={<VideoLogo platform={platform} />}
      count={videos.length}
      newest={videos[0]}
      newCount={newCount}
      open={open}
      onMenu={onMenu}
      onToggle={onToggle}
      card={{ videos }}
    />
  )
}

// One video: a click opens it in the player window and marks it as opened; it stays in To watch
// until it's ticked. A video that's gone can't be opened, only removed from the list. In a playlist
// (playlistId): the next one follows at its end and it can't be moved to a folder. In a playlist or
// in Rewatch (kept), it stays there grayed once watched. In Rewatch: when it was last watched.
// Three lines beside the picture: title (2 lines), channel, then date and extras; the row is as
// high as its picture. New: a blue dot after the date, not once started (its bar shows it). In the
// Queue group (queued: that group's id): a second copy of the row, dragged only to change its place
// in the Queue; a playlist's video shows its playlist (from) instead of its channel; one of
// Rewatch's in To watch's group (ofRewatch) gets a ↻ icon, Music's a music note. after: the videos after it in its list, for ⏭.
// toQueue: it can be dragged into the Queue (videoDrag.ts); a playlist's video only there.
// Picking several videos (Ctrl+click, Shift+click a range; user, 2026-11-18): a row's part of it.
// Its key is the row's data-item, so a video shown twice (Queue and below) is two rows.
type RowPick = { on: boolean; many: boolean; click: (e: React.MouseEvent, key: string) => void; drop: () => void }
const rowKey = (videoId: string, playlistId?: string, queued?: string) => `${queued ? 'queued ' : ''}${playlistId ? `${playlistId} ${videoId}` : videoId}` // i18n-ok

// A row's folder button (shown on hover): the folder's emoji and name, if it says one; open = its list is showing
interface FolderButton {
  name?: string
  open: boolean
  onOpen: (box: DOMRect) => void
}

function VideoRow({ video, isNew, depth = 0, playlistId, kept = !!playlistId, lastWatched, queued, ofRewatch, from, after, toQueue, pick, folderButton, onMenu, onOpenRow }: {
  video: FeedVideo
  isNew: boolean
  depth?: number
  playlistId?: string
  kept?: boolean
  lastWatched?: boolean
  queued?: string
  ofRewatch?: boolean
  from?: string
  after?: UpNext[]
  toQueue?: { leaves: boolean }
  pick?: RowPick // none: this list can't pick (Watched), or the video is gone
  folderButton?: FolderButton
  onMenu?: (x: number, y: number) => void
  onOpenRow: (id: string) => void
}) {
  const position = useResumePosition(video.id)
  // Stopped partway: its progress on the thumbnail
  const opened = position && !video.watched && !video.gone ? position : null
  const showLastWatched = !!lastWatched && !!video.watchedAt
  // An unwatched Twitch past stream: when Twitch deletes it (user: catching up on a long one),
  // only in its last week (user: always shown, it crowded the rows)
  const deletionSoon = video.platform === 'twitch' && video.kind === 'archive' && !!video.keep && !video.watched && !video.gone && video.published + video.keep * 86_400_000 - Date.now() < DELETION_SOON
  // i18n-ok
  const deletion = deletionSoon ? twitchDeletionText(video.published, video.keep!) : null
  const rowRef = useRef<HTMLLIElement>(null)
  const hover = useHoverTip(CARD_DELAY)
  const shows = useCardPieces()
  const withCard = VIDEO_PIECES.some(shows)
  // The card shows the whole title and channel: no browser tooltip then
  const tooltips = !withCard || !shows('videoDetails')
  const key = rowKey(video.id, playlistId, queued)
  const place = useRowPlace(depth)
  function open(e: React.MouseEvent) {
    if (pick && (e.ctrlKey || e.metaKey || e.shiftKey)) {
      pick.click(e, key)
      return
    }
    pick?.drop()
    playVideo(video, playlistId, undefined, after)
    void markOpened(video.id)
  }
  return (
    <li
      ref={rowRef}
      className={`video-row${place.inSection}${video.gone ? ' gone' : ''}${kept && video.watched ? ' seen' : ''}${pick?.on ? ' picked' : ''}`}
      style={place.style}
      data-item={key}
      data-depth={depth || undefined}
      data-pick={pick ? key : undefined}
      data-queue-group={queued}
      data-queue-id={queued && video.id}
      // No dragging while several are picked (user): which ones would move isn't clear
      onPointerDown={pick?.many ? undefined : queued ? (e) => dragInQueue(e, video, { open: onOpenRow, episode: !!playlistId }) : playlistId && !toQueue ? undefined : (e) => dragVideo(e, video, { open: onOpenRow, toQueue, episode: !!playlistId })}
      onDragStart={(e) => e.preventDefault()} // the thumbnail's own dragging
      // The usual one-video menu; the picks drop, so it's clear it's for this one (user)
      onContextMenu={(e) => {
        e.preventDefault()
        pick?.drop()
        onMenu?.(e.clientX, e.clientY)
      }}
    >
      <button className="video-row-open" disabled={video.gone} onClick={open} {...(withCard && hover.props)}>
        <VideoThumb video={video} opened={opened} />
        <span className="video-text">
          <span className="video-title" title={tooltips ? video.title : undefined}>{video.title}</span>
          <span className="video-meta video-by">
            {kept && video.watched && <Check size={14} className="video-seen" aria-label={t('Watched')} />}
            {ofRewatch && <Repeat size={14} className="video-logo" aria-label={t('In Rewatch')} />}
            {queued && video.music && <Music size={14} className="video-logo" aria-label={t('In Music')} />}
            {from ? <ListVideo size={15} className="video-logo" aria-label={t('Playlist')} /> : <VideoLogo platform={video.platform} />}
            <span className="video-channel" title={tooltips ? from ?? video.channel : undefined}>{from ?? video.channel}</span>
          </span>
          <span className="video-meta">
            <span className="video-date">{videoDay(video)}</span>
            {video.gone && <span className="video-extra">{t('No longer available')}</span>}
            {showLastWatched && <span className="video-extra">{lastWatchedText(video.watchedAt!)}</span>}
            {deletion && <span className="video-extra">{deletion}</span>}
            {/* A blue dot after the date (user, 2026-12-08), blue like the column's. Started: its bar
                on the picture says so; a stream still live says so on its picture. */}
            {isNew && !opened && <span className="video-new-dot" role="img" aria-label={t('New')} title={t('New')} />}
          </span>
        </span>
      </button>
      {folderButton && (
        <button
          className={`video-row-action video-row-folder${folderButton.open ? ' menu-open' : ''}`}
          title={t('Move to folder')}
          onClick={(e) => folderButton.onOpen(e.currentTarget.getBoundingClientRect())}
        >
          <FolderInput size={16} />
          {folderButton.name && <span className="video-row-folder-name">{folderButton.name}</span>}
        </button>
      )}
      {video.watched ? (
        <>
          <button className="video-row-action" title={t('Back to To watch')} onClick={() => void setWatched(video.id, false)}>
            <Undo2 size={16} />
          </button>
          {!kept && (
            <button className="video-row-action" title={t('Remove from Watched')} onClick={() => void clearWatched([video.id])}>
              <X size={16} />
            </button>
          )}
        </>
      ) : video.gone ? (
        <button className="video-row-action" title={t('Remove')} onClick={() => void clearWatched([video.id])}>
          <X size={16} />
        </button>
      ) : (
        <button
          className="video-row-action"
          title={video.music ? t('Done: remove from Music') : t('Mark as watched')}
          onClick={() => void (video.music ? clearWatched([video.id]) : setWatched(video.id, true))}
        >
          <Check size={16} />
        </button>
      )}
      {withCard && hover.open && (
        <TipBox at={rowRef} className="video-card">
          <VideoCardContent video={video} opened={opened} from={from} shows={shows} />
        </TipBox>
      )}
    </li>
  )
}

// The Queue on the right (user, 2026-12-08) once the list keeps ~420 px beside it: how many columns
// fit, 2 (the list and the Queue) or 3 (To watch's column of names too); fewer, the Queue goes in
// the list. Also gives CSS the bar's and the page's heights for the pinned columns. Measured before
// the list loads, so its scroll is put back in the right layout.
const TWO_COLUMNS = 660
const THREE_COLUMNS = 860
function useColumnRoom(pageRef: RefObject<HTMLElement | null>, columnRef: RefObject<HTMLDivElement | null>) {
  const [room, setRoom] = useState(1)
  useLayoutEffect(() => {
    const page = pageRef.current
    const column = columnRef.current
    if (!page || !column) return
    const bar = column.querySelector<HTMLElement>('.video-toolbar')
    const fit = () => {
      const style = getComputedStyle(column)
      const width = column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setRoom(width >= THREE_COLUMNS ? 3 : width >= TWO_COLUMNS ? 2 : 1)
      column.style.setProperty('--video-bar-height', `${bar?.offsetHeight ?? 0}px`)
      column.style.setProperty('--video-page-height', `${page.clientHeight}px`)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(page)
    watch.observe(column)
    if (bar) watch.observe(bar)
    return () => watch.disconnect()
  }, [pageRef, columnRef])
  return room
}

// The Queue on top (Settings → Video, mockup video-topics-8.html): always open, its videos on as many
// lines as needed up to the lines that hold ~10 at this width (12 with 3 per line), then it scrolls
// (user, 2026-12-08), and no taller than about a third of the page (user, 2026-12-09: short windows),
// always whole lines, at least one. Measured where the first line that doesn't fit starts. Its
// height goes to CSS (--queue-top-height), so the list's headings pin under it.
const QUEUE_TOP_MAX = 10
function useQueueTopFit(boxRef: RefObject<HTMLUListElement | null>, shown: string) {
  useLayoutEffect(() => {
    const box = boxRef.current
    const main = box?.parentElement
    const page = box?.closest<HTMLElement>('.page')
    if (!box || !main || !page) return
    const fit = () => {
      const style = getComputedStyle(box)
      const columns = style.gridTemplateColumns.split(' ').length
      const tiles = box.querySelectorAll<HTMLElement>('[data-queue-group]')
      const cutAt = (tile: HTMLElement) => tile.offsetTop - parseFloat(style.paddingTop) - (parseFloat(style.rowGap) || 0)
      // Where each line after the first starts, up to the one past ~10 videos (0 = no limit)
      const lines = Math.ceil(QUEUE_TOP_MAX / columns)
      const third = page.clientHeight / 3
      let cut = 0
      for (let line = 1; line <= lines; line++) {
        const next = tiles[line * columns]
        if (!next) {
          // All of them fit in these lines: the whole box, unless it's taller than a third
          const end = Math.max(...[...tiles].map((tile) => tile.offsetTop + tile.offsetHeight)) - parseFloat(style.paddingTop)
          if (line === 1 || end <= third) cut = 0
          break
        }
        const at = cutAt(next)
        if (line > 1 && at > third) break
        cut = at
      }
      box.style.maxHeight = cut ? `${cut}px` : ''
      main.style.setProperty('--queue-top-height', `${box.offsetHeight}px`)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(box)
    watch.observe(main)
    watch.observe(page)
    return () => {
      watch.disconnect()
      main.style.removeProperty('--queue-top-height')
    }
  }, [boxRef, shown])
}

// The column lights the part whose heading is pinned at the top: the last heading that reached
// the first one's place (all pinned headings pile up there; at the top of the page the first one
// is still in its place). At the page's end: the last part, which may be too short to get there.
// A click on a line scrolls its heading to the top: measured where it is in the list, not pinned.
function useTocSpy(pageRef: RefObject<HTMLElement | null>, listRef: RefObject<HTMLElement | null>, keys: string) {
  const [lit, setLit] = useState('')
  useEffect(() => {
    const page = pageRef.current
    if (!page || !keys) return
    let frame = 0
    const spy = () => {
      frame = 0
      const heads = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-toc]') ?? [])]
      if (!heads.length) return
      const atEnd = page.scrollTop + page.clientHeight >= page.scrollHeight - 2
      const pinned = heads[0].getBoundingClientRect().top + 1
      const last = atEnd && page.scrollTop > 0 ? heads.at(-1)! : heads.filter((head) => head.getBoundingClientRect().top <= pinned).at(-1)!
      setLit(last.dataset.toc!)
    }
    const onScroll = () => (frame ||= requestAnimationFrame(spy))
    spy()
    page.addEventListener('scroll', onScroll)
    window.addEventListener('resize', onScroll)
    return () => {
      cancelAnimationFrame(frame)
      page.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [pageRef, listRef, keys])
  // The lit line stays in view in the column, when it's taller than the page
  useEffect(() => {
    const line = document.querySelector<HTMLElement>(`.video-toc-line[data-key="${CSS.escape(lit)}"]`)
    const column = line?.parentElement
    if (!line || !column) return
    if (line.offsetTop < column.scrollTop) column.scrollTop = line.offsetTop
    else if (line.offsetTop + line.offsetHeight > column.scrollTop + column.clientHeight) column.scrollTop = line.offsetTop + line.offsetHeight - column.clientHeight
  }, [lit])
  function jump(key: string) {
    const head = listRef.current?.querySelector<HTMLElement>(`[data-toc="${CSS.escape(key)}"]`)
    if (!head) return
    head.style.position = 'static'
    head.scrollIntoView({ block: 'start', behavior: animationsOn() ? 'smooth' : 'auto' })
    head.style.position = ''
  }
  return [lit, jump] as const
}

// The Video tab (video.ts). Uses the Games tab's page layout (.games).
function VideoView() {
  const pageRef = useRef<HTMLElement>(null)
  usePage(pageRef)
  const columnRef = useRef<HTMLDivElement>(null)
  const room = useColumnRoom(pageRef, columnRef)
  const feed = useVideoFeed()
  // Old channel sub-folders become your own, once (videoFolders.ts)
  useEffect(() => void convertChannelFolders(), [])
  // Videos sorted before suggestions teach too: their clue filled once the list is loaded
  const cluesFilled = useRef(false)
  useEffect(() => {
    if (!feed || cluesFilled.current) return
    cluesFilled.current = true
    void fillOldClues([...feed.toWatch, ...feed.rewatch, ...feed.music, ...feed.watched])
  }, [feed])
  const newIds = useNewVideos(feed)
  const { checking, errors } = useChecking()
  // The list and follow last shown, on this PC (user, 2026-11-16): the tab reopens on them
  const [storedList, setList] = useLocalState<List>('syncr.video.list', 'towatch')
  // Rewatch and Music are lines of To watch's column now (DECISIONS.md "To watch, folders and
  // suggestions"): the bar only has To watch and Watched
  const pickedList: List = storedList === 'watched' ? 'watched' : 'towatch'
  // What To watch's column picked: all, sort (no folder), rewatch, music, f:<folder>, c:<channel>,
  // cf:<channel> (that channel's old sub-folders), p:<playlist>. One that's gone: All.
  const [storedFilter, setFilter] = useLocalState('syncr.video.filter', 'all')
  const [closedFolders, setClosedFolders] = useLocalState<string[]>('syncr.video.closedFolders', []) // sub-folders hidden in the column
  const [channelFind, setChannelFind] = useState('') // the column's channel search
  const savedOrder = useSectionOrder('towatch')
  const savedRewatchOrder = useSectionOrder('rewatch')
  const [layout, setLayout] = useLocalState<ListLayout>('syncr.video.layout', 'list')
  const listClass = `video-list${useBigPictures() ? ' big-pictures' : ''}${layout === 'grid' ? ' grid' : ''}` // i18n-ok
  // Widened: the old Rewatch and Music list code is still there until the cleanup step
  const list = pickedList as List
  const [channel, setChannel] = useLocalState('syncr.video.follow', 'all') // a follow's id, or all of them
  const [adding, setAdding] = useState<string | null>(null) // Add a follow open, with the link it starts with
  const [addingVideos, setAddingVideos] = useState<{ text?: string } | null>(null) // Add videos open (text: links pasted in the tab)
  const [addingPlaylist, setAddingPlaylist] = useState(false)
  const [playlistMenu, setPlaylistMenu] = useState<{ playlist: VideoPlaylist; x: number; y: number } | null>(null)
  const [removingPlaylist, setRemovingPlaylist] = useState<VideoPlaylist | null>(null)
  // A new folder (with where it goes, the row to open to show it, the video to move into it), or a
  // folder to rename
  const [naming, setNaming] = useState<{ parentId: string | null; sub?: boolean; channel?: string; openId?: string; videos?: FeedVideo[]; playlistId?: string } | { folder: VideoFolder } | null>(null)
  const [barMenu, setBarMenu] = useState<{ kind: 'add' | 'more'; x: number; y: number } | null>(null)
  const [channelMenu, setChannelMenu] = useState<{ key: string; openId: string; x: number; y: number; follow?: VideoFollow; folders?: boolean } | null>(null)
  // A video's right-click menu (a playlist's video: only the Queue's item, it can't be moved)
  const [moving, setMoving] = useState<{ video: FeedVideo; x: number; y: number; episode?: boolean } | null>(null)
  const [folderMenu, setFolderMenu] = useState<{ folder: VideoFolder; x: number; y: number } | null>(null)
  const [folderPick, setFolderPick] = useState<{ video: FeedVideo; x: number; y: number } | null>(null) // the folder button's list
  const folderButtonOn = useFolderButton()
  // The picked rows (RowPick), the row a Shift+click range starts from, and the bar's folder list
  const [picks, setPicks] = useState<ReadonlySet<string>>(() => new Set())
  const pickStart = useRef<string | null>(null)
  const [pickFolders, setPickFolders] = useState<{ x: number; y: number } | null>(null)
  // The message at the bottom for a few seconds (videos filed by Enter), with Undo
  // (and what Add videos added: its skipped links under it, then it stays until closed)
  const [undo, setUndo] = useState<{ label: string; restore?: () => void; skipped?: SkippedLink[] } | null>(null)
  useEffect(() => {
    if (!undo || undo.skipped) return
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS)
    return () => window.clearTimeout(timer)
  }, [undo])
  const [deleting, setDeleting] = useState<VideoFolder | null>(null)
  // Picked videos to delete, once the bar's bin is clicked (asks first: gone on every device)
  const [deletingPicks, setDeletingPicks] = useState<{ videos: FeedVideo[]; skipped: boolean } | null>(null)
  const [listOpen, setListOpen] = useState(false)
  const [markingAll, setMarkingAll] = useState(false)
  const [clearingAll, setClearingAll] = useState(false)
  const [grouped] = useLocalState('syncr.video.byChannel', false)
  const [openGroups, setOpenGroups] = useLocalState<string[]>('syncr.video.openGroups', [])
  // The Queue group (videoQueue.ts), at the top of To watch and of Rewatch: shown or not, with
  // Rewatch's items in To watch or not (More menu), folded or not (open at first)
  const [showQueue, setShowQueue] = useLocalState('syncr.video.showQueue', true)
  const [queueRewatch, setQueueRewatch] = useLocalState('syncr.video.queueRewatch', true)
  const [queueFolded, setQueueFolded] = useLocalState('syncr.video.queueFolded', false)
  const [partFolded, setPartFolded] = useLocalState('syncr.video.partFolded', false) // Rewatch's list
  // The search row (null: closed; 🔍 or Ctrl+F opens it). While searching, every group with a match
  // shows open; a click folds one for this search only (searchFolded), what's remembered stays.
  const [search, setSearch] = useState<string | null>(null)
  const query = search?.trim() ?? ''
  const searching = !!query
  const searchRef = useRef<HTMLInputElement>(null)
  const [searchFolded, setSearchFolded] = useState<{ query: string; ids: ReadonlySet<string> }>({ query: '', ids: new Set() })
  const foldedNow = (id: string) => searchFolded.query === query && searchFolded.ids.has(id)
  function foldForSearch(id: string) {
    const ids = new Set(searchFolded.query === query ? searchFolded.ids : [])
    if (ids.has(id)) ids.delete(id)
    else ids.add(id)
    setSearchFolded({ query, ids })
  }
  const isOpen = (id: string) => (searching ? !foldedNow(id) : openGroups.includes(id))
  const queueOpen = searching ? !foldedNow('queue') : !queueFolded
  const partOpen = searching ? !foldedNow('part') : !partFolded

  const queue = useQueue()
  const follows = feed?.follows
  // The filter's follows: music ones in Music, the others elsewhere
  const listFollows = follows?.filter((follow) => !!follow.music === (list === 'music'))
  const anyMusic = !!follows?.some((follow) => follow.music) || !!feed?.music.length
  // Reopened on Music with no music left: To watch. Only on opening: removing the last music
  // follow while in Music keeps you there, as before.
  // Last left on the old Rewatch or Music list: To watch with that line picked
  const openingChecked = useRef(false)
  useEffect(() => {
    if (openingChecked.current || !feed) return
    openingChecked.current = true
    if (storedList === 'rewatch' || storedList === 'music') {
      setList('towatch')
      setFilter(storedList)
    }
  }, [feed, storedList, setList, setFilter])
  // A follow that was just removed: back to all of them. Only Watched has the follow list now
  // (To watch has its column).
  const shownChannel = list === 'watched' && listFollows?.some((follow) => follow.id === channel) ? channel : 'all'
  useListScroll(pageRef, list, !!feed, list === 'towatch' ? storedFilter : shownChannel)
  // Rewatch's videos are only in its folders (videosIn)
  const videos = (list === 'towatch' ? feed?.toWatch : list === 'watched' ? feed?.watched : list === 'music' ? feed?.music : [])?.filter((video) => shownChannel === 'all' || video.followId === shownChannel)
  const listRef = useRef<HTMLElement>(null) // the list, or all its columns (the Queue on the right, To watch's names)
  // One channel chosen: there's nothing to group. Watched is one plain list, watched last on top.
  const grouping = grouped && shownChannel === 'all' && list === 'music'
  const toc = list === 'towatch' // the column layout (columnLines, filteredRows)
  // The Queue as a small list on a side, in view while the list scrolls (user, 2026-12-08), unless
  // set to show on top (Settings → Video) or the window is too narrow for it. queueRight: on a side,
  // queueLeft: that side is the left. The column of names: at the window's edge, left or right.
  const queuePlace = useQueuePlace()
  const columnRight = useColumnRight()
  const queueRight = showQueue && queuePlace !== 'top' && (list === 'towatch' || list === 'rewatch') && room >= (toc ? 3 : 2)
  const queueLeft = queueRight && toc && queuePlace === 'left'
  // The list loading counts as a change all at once too: its rows don't grow in when the tab opens
  // (which also put the remembered scroll back to the top, the page being short meanwhile)
  // A drop into or out of the Queue too: its rows are already in place (videoDrag.ts)
  const queueDrops = useQueueDrops()
  const videoLifted = useVideoLifted()
  useListItems(listRef, `${list} ${shownChannel} ${storedFilter} ${grouping} ${!!feed} ${queueDrops} ${layout} ${queueRight} ${queueLeft} ${columnRight} ${query}`) // a search shows its rows at once
  const tagNew = (video: FeedVideo) => (newIds.has(video.id) || isRecent(video)) && !video.opened && !video.gone && !video.watched
  const toggleGroup = (id: string) => (searching ? foldForSearch(id) : setOpenGroups((now) => (now.includes(id) ? now.filter((other) => other !== id) : [...now, id])))
  const anyVideos = !!feed?.toWatch.length || !!feed?.watched.length
  // Under its button, ending at its right edge
  function openBarMenu(kind: 'add' | 'more', button: HTMLElement) {
    const box = button.getBoundingClientRect()
    setBarMenu({ kind, x: box.right, y: box.bottom + 4 })
  }
  // Shows where it went: To watch, all follows, its group open
  const openRow = (id: string) => (id === 'queue' ? setQueueFolded(false) : setOpenGroups((now) => (now.includes(id) ? now : [...now, id])))
  function showAdded(id: string) {
    setList('towatch')
    setChannel('all')
    // A new video lands in To sort: All or To sort shows it
    if (storedFilter !== 'sort') setFilter('all')
    openRow(id)
  }
  // Add videos is done: the list shows where they went (kept when the column already shows it), and
  // the message says how many, with the skipped links under it
  function showAddedVideos({ added, skipped }: AddedVideos, folderId: string | null) {
    setList('towatch')
    setChannel('all')
    if (!folderId) {
      if (storedFilter !== 'sort') setFilter('all')
    } else if (folderId === REWATCH) setFilter('rewatch')
    else {
      const shown = storedFilter === 'rewatch' ? REWATCH : storedFilter.startsWith('f:') ? storedFilter.slice(2) : null
      if (!shown || !isInside(folderId, shown)) setFilter(`f:${folderId}`)
    }
    for (const followId of new Set(added.map((one) => one.followId))) openRow(followId)
    const place = folderId ? placeLabel(folderOf(folderId)) : t('To sort')
    const label = plural(added.length, '{n} video added to {place}', '{n} videos added to {place}', { place })
    setUndo(skipped.length ? { label: `${label} · ${plural(skipped.length, '{n} link skipped', '{n} links skipped')}`, skipped } : { label })
  }
  // A link pasted with Ctrl+V anywhere in the tab but a text field or a window, or copied before
  // the shortcut (videoPaste.ts): its line under the bar, then what to show once it's read
  const pasted = useSyncExternalStore(subscribePaste, pasteLine)
  const nextAction = useSyncExternalStore(subscribePaste, pasteAction)
  useEffect(() => {
    if (!nextAction) return
    pasteActionDone()
    if (nextAction.kind === 'follow') setAdding(nextAction.link)
    else if (nextAction.kind === 'queue') {
      setList('towatch')
      setChannel('all')
      setQueueFolded(false)
    }
    else showAdded(nextAction.id)
  })
  useEffect(() => {
    function onPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.dialog')) return
      const text = event.clipboardData?.getData('text/plain') ?? ''
      // Several links: Add videos, filled in
      if (linksIn(text).length > 1) {
        event.preventDefault()
        setAddingVideos({ text })
        return
      }
      const url = linkIn(text)
      if (!url) return
      event.preventDefault()
      void pasteLink(url, false)
    }
    document.addEventListener('paste', onPaste)
    return () => document.removeEventListener('paste', onPaste)
  }, [])
  // Ctrl+F: the search row with the cursor in it (its text selected when already open), unless a
  // window is open
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || document.querySelector('.dialog')) return
      e.preventDefault()
      setSearch((now) => now ?? '')
      searchRef.current?.select() // a new row gets the cursor by itself (autoFocus)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Enter on a video in To sort (enterAction, set below with the list), unless typing or a window or
  // menu is open
  const enterAction = useRef<() => boolean>(() => false)
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || document.querySelector('.dialog, .context-menu')) return
      if ((e.target as Element).closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (enterAction.current()) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // The picks drop on another list or follow, on Escape (a menu or window open closes first), and
  // on a click on empty space in the tab (a scroll bar's isn't a click)
  useEffect(() => {
    pickStart.current = null
    setPicks(new Set())
  }, [list, shownChannel, storedFilter])
  const anyPicked = picks.size > 0
  useEffect(() => {
    if (!anyPicked) return
    const drop = () => {
      pickStart.current = null
      setPicks(new Set())
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.context-menu, .dialog') && drop()
    // Pressed and let go on empty space: a press on a row let go elsewhere (trying to drag) keeps them
    const outside = (e: Event) => !(e.target as Element).closest('[data-pick], .video-pick-bar')
    let pressedOutside = false
    const onDown = (e: PointerEvent) => (pressedOutside = outside(e))
    const onClick = (e: MouseEvent) => pressedOutside && outside(e) && drop()
    const page = pageRef.current
    window.addEventListener('keydown', onKey)
    page?.addEventListener('pointerdown', onDown)
    page?.addEventListener('click', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      page?.removeEventListener('pointerdown', onDown)
      page?.removeEventListener('click', onClick)
    }
  }, [anyPicked])
  const allFolders = feed?.folders ?? []
  const folders = shownChannel === 'all' && list !== 'watched' ? allFolders : []
  // Rewatch is at the bottom, not among the folders by name; Music is a list of its own; Added by you's show with your others
  const foldersIn = (parentId: string | null) => folders.filter((folder) => folder.parentId === parentId && !folder.channel && !builtIn(folder.id))
  // Folders inside one, in the column's order (dragged there, user 2026-12-09): Rewatch's in its old list's
  const inColumnOrder = (parentId: string, inside: VideoFolder[]) =>
    inOrder(parentId === REWATCH ? savedRewatchOrder : savedOrder, inside.map((folder) => folder.id)).flatMap((id) => inside.filter((folder) => folder.id === id))
  const rewatchIds = inRewatch(allFolders)
  // Rewatch's videos (feed.rewatch) only show in To watch with all follows, like folders
  const videosIn = (folderId: string) => (rewatchIds.has(folderId) ? feed?.rewatch ?? [] : videos ?? []).filter((video) => video.folderId === folderId)
  // The videos after this one among those shown with it (siblings), for ⏭: never one that's gone,
  // nor a watched one (as in playlists), except in Watched where they all are
  const upNextOf = (video: FeedVideo, siblings: FeedVideo[]): UpNext[] =>
    siblings.slice(siblings.indexOf(video) + 1).filter((other) => !other.gone && (list === 'watched' || !other.watched)).map((other) => ({ video: other }))
  // The rows shown in this render that can be picked: a pick whose row went (folded, watched...)
  // no longer counts. Watched too (user, 2026-11-23).
  const pickRows = new Map<string, { video: FeedVideo; episode: boolean }>()
  const dropPicks = () => {
    pickStart.current = null
    setPicks((now) => (now.size ? new Set() : now))
  }
  // Ctrl+click: one more or one less · Shift+click: from the last clicked row to this one, in the
  // order shown (Ctrl+Shift adds that range to the others), like Windows' file lists
  function clickPick(e: React.MouseEvent, key: string) {
    const order = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])].map((row) => row.dataset.pick!)
    const from = pickStart.current && order.includes(pickStart.current) ? order.indexOf(pickStart.current) : -1
    if (e.shiftKey && from >= 0) {
      const to = order.indexOf(key)
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      setPicks((now) => new Set([...(e.ctrlKey || e.metaKey ? now : []), ...range]))
      return
    }
    pickStart.current = key
    setPicks((now) => {
      const next = new Set(now)
      if (!e.shiftKey && next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  function pickOf(video: FeedVideo, playlistId?: string, queued?: string): RowPick | undefined {
    if (video.gone) return undefined
    const key = rowKey(video.id, playlistId, queued)
    pickRows.set(key, { video, episode: !!playlistId })
    return { on: picks.has(key), many: picks.size > 1, click: clickPick, drop: dropPicks }
  }
  // Outside Watched, a watched video is one of Rewatch's: it stays, grayed
  const videoRow = (video: FeedVideo, siblings: FeedVideo[], depth = 0) => (
    <VideoRow key={video.id} video={video} isNew={tagNew(video)} depth={depth} kept={list !== 'watched'} lastWatched={!!video.folderId && rewatchIds.has(video.folderId)} after={upNextOf(video, siblings)} toQueue={toQueue(video)} pick={pickOf(video)} folderButton={folderButtonOf(video)} onMenu={(x, y) => setMoving({ video, x, y })} onOpenRow={openRow} />
  )
  // The folder button on hover (Settings → Video): videos you can sort, in To watch and Rewatch. It
  // names the video's folder, unless that's the one picked in the column (the grid: its icon only).
  const folderButtonOf = (video: FeedVideo): FolderButton | undefined => {
    if (!folderButtonOn || list === 'watched' || video.gone) return undefined
    const folder = video.folderId && video.folderId !== ADDED && video.folderId !== MUSIC ? folderOf(video.folderId) : undefined
    const shown = folder && filter !== `f:${folder.id}` && !(folder.id === REWATCH && filter === 'rewatch')
    return {
      name: shown ? placeLabel(folder) : undefined,
      open: folderPick?.video.id === video.id,
      onOpen: (box) => setFolderPick({ video, x: box.right, y: box.bottom + 4 }),
    }
  }
  const folderName = (folder: VideoFolder) => (folder.id === REWATCH ? t('Rewatch') : folder.name)
  // The rows of the videos the search keeps; ⏭ still goes on through all of them
  const foundRows = (all: FeedVideo[], depth: number) => all.filter((video) => found(video)).map((video) => videoRow(video, all, depth))
  // The search: a video shows when its title (DeArrow's or YouTube's) or channel matches, or the name
  // of its playlist or of a folder it's in (a name that matches shows all of it)
  const nameHit = (name: string) => searchMatches(query, [name])
  function folderHit(folderId: string | null | undefined) {
    for (let folder = allFolders.find((other) => other.id === folderId); folder; folder = allFolders.find((other) => other.id === folder!.parentId)) {
      if (nameHit(folderName(folder))) return true
    }
    return false
  }
  const found = (video: FeedVideo, playlist?: VideoPlaylist) =>
    !searching || searchMatches(query, [video.title, video.originalTitle, video.channel]) || (playlist ? nameHit(playlist.name) || folderHit(placeOf(playlist)) : folderHit(video.folderId))
  // Every folder to choose from, each under its parent and one step right per level, in the
  // column's order
  type FolderChoice = { folder: VideoFolder; depth: number }
  function folderChoices(level: VideoFolder[], depth = 0): FolderChoice[] {
    return level.flatMap((folder) => {
      const inside = allFolders.filter((other) => other.parentId === folder.id)
      return [{ folder, depth }, ...folderChoices(inColumnOrder(folder.id, inside), depth + 1)]
    })
  }
  // A folder's line in a Move to folder list: its emoji (Rewatch: its icon), its name
  const folderLine = ({ folder, depth }: FolderChoice): MenuItem =>
    folder.id === REWATCH ? { label: folderName(folder), icon: Repeat, indent: depth } : { label: folder.name, emoji: folderEmoji(folder), indent: depth }
  // The folder at the top of this one: its channel says whose it is (none: your own)
  function topFolder(folder: VideoFolder | undefined) {
    while (folder?.parentId) {
      const { parentId } = folder
      folder = allFolders.find((other) => other.id === parentId)
    }
    return folder
  }
  function inOwnFolder(video: FeedVideo) {
    const top = topFolder(allFolders.find((other) => other.id === video.folderId))
    return !!top && !top.channel
  }
  // Your own folders in the column's order (those in the old Added by you too), then Rewatch with its own
  function ownFolderChoices() {
    const tops = allFolders.filter((folder) => (!folder.parentId || folder.parentId === ADDED) && !folder.channel && !builtIn(folder.id))
    return folderChoices([
      ...inOrder(savedOrder, tops.map((folder) => folder.id)).flatMap((id) => tops.filter((folder) => folder.id === id)),
      ...allFolders.filter((folder) => folder.id === REWATCH),
    ])
  }
  // Add videos' "Put them in": the same folders (not Music's: only songs go there), and it starts on
  // the folder picked in the column (Rewatch's line: Rewatch), else To sort ('')
  const addPlaces = () => ownFolderChoices().map(({ folder, depth }) => ({ id: folder.id, label: placeLabel(folder), depth }))
  function addStart() {
    const picked = filter === 'rewatch' ? REWATCH : filter.startsWith('f:') ? filter.slice(2) : ''
    return addPlaces().some((place) => place.id === picked) ? picked : ''
  }
  // A playlist's Move to folder list: your own folders only (a playlist isn't a channel's)
  function playlistFolderItems(playlist: VideoPlaylist): MenuItem[] {
    return [
      ...ownFolderChoices().map((choice): MenuItem => ({
        ...folderLine(choice),
        checked: choice.folder.id === placeOf(playlist),
        onClick: () => void changePlaylist(playlist.id, { folderId: choice.folder.id }),
      })),
      { label: t('New folder…'), icon: FolderPlus, divider: true, onClick: () => setNaming({ parentId: null, playlistId: playlist.id }) },
      // One kept in the old Added by you shows as in no folder
      ...(placeOf(playlist) && placeOf(playlist) !== ADDED ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: () => void changePlaylist(playlist.id, { folderId: null }) }] : []),
    ]
  }

  // One video's folders (its menu), or the picked ones' (the bar: their channel's only when they
  // all share it). All music or none (pickedFolders).
  function videoFolderItems(moved: FeedVideo[], onDone?: () => void): MenuItem[] {
    const [video] = moved
    // A music video: Music's folders only
    const own = video.music ? folderChoices(allFolders.filter((folder) => folder.parentId === MUSIC)) : ownFolderChoices()
    const oneChannel = moved.every((other) => channelKey(other) === channelKey(video))
    // A channel's old sub-folders (until they become your own when the tab opens): under its name
    const theirs = video.music || !oneChannel ? [] : allFolders.filter((folder) => !folder.parentId && folder.channel === channelKey(video))
    const items = (choices: FolderChoice[], section?: string) => choices.map((choice, index): MenuItem => ({
      ...folderLine(choice),
      section: index === 0 ? section : undefined,
      checked: moved.every((other) => other.folderId === choice.folder.id),
      onClick: () => {
        for (const other of moved) void moveToFolder(other, choice.folder.id)
        onDone?.()
      },
    }))
    return [
      ...items(own, own.length > 0 && theirs.length > 0 ? t('Your folders') : undefined),
      ...items(folderChoices(theirs), video.channel),
    ]
  }
  // One video's Move to folder list: in its right-click menu and under its folder button
  function moveToItems(video: FeedVideo): MenuItem[] {
    const suggested = suggestedItem(video)
    const folders = videoFolderItems([video])
    return [
      ...suggested,
      ...folders.map((item, index) => (index === 0 && suggested.length ? { ...item, divider: true } : item)),
      { label: t('New folder…'), icon: FolderPlus, divider: true, onClick: () => setNaming({ parentId: video.music ? MUSIC : null, videos: [video] }) },
      ...(grouping && !video.music
        ? [{
            label: t('New folder in {name}…', { name: video.channel }),
            icon: FolderPlus,
            onClick: () => setNaming({ parentId: null, channel: channelKey(video), openId: video.followId, videos: [video] }),
          }]
        : []),
      ...(video.folderId ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: () => void moveToFolder(video, null) }] : []),
    ]
  }
  // ---------- Suggestions (videoSuggest.ts) ----------
  // Only for a video in To sort (no folder, or the old Added by you), never a song or a playlist's
  const inToSort = (video: FeedVideo) => list !== 'watched' && !video.music && (!video.folderId || video.folderId === ADDED)
  const suggestionOf = (video: FeedVideo) => (feed && inToSort(video) ? suggestFolder(feed.suggest, clueOf(video)) : null)
  // The folder window's suggestion part: for folders that may be suggested (not in Rewatch or
  // Music), a new one too when it goes at the top or inside one of them
  const folderSuggestions = (): FolderSuggestions | undefined => {
    if (!feed || !naming) return undefined
    const { suggestFolders: folders, teachers } = feed
    const may = (id: string | null) => id === null || folders.some((folder) => folder.id === id)
    if ('folder' in naming) return may(naming.folder.id) ? { folder: naming.folder, folders, teachers } : undefined
    return !naming.channel && may(naming.parentId) ? { folders, teachers } : undefined
  }
  // Why, short: "in Outdoors · same channel + “hike”, “island”"
  function reasonOf(suggestion: Suggestion) {
    const parent = folderOf(folderOf(suggestion.folderId)?.parentId ?? null)
    const quoted = (words: string[]) => words.map((word) => t('“{word}”', { word })).join(', ')
    const why = [suggestion.sameChannel ? t('same channel') : '', quoted(suggestion.yourWords), quoted(suggestion.learnedWords)].filter(Boolean).join(' + ')
    return [parent ? t('in {name}', { name: parent.name }) : '', why].filter(Boolean).join(' · ')
  }
  // The ✦ line, first in a video's menu and its folder lists: the suggested folder and why
  function suggestedItem(video: FeedVideo): MenuItem[] {
    const suggestion = suggestionOf(video)
    const folder = suggestion && folderOf(suggestion.folderId)
    if (!suggestion || !folder) return []
    const reason = reasonOf(suggestion)
    return [{ label: folder.name, icon: WandSparkles, emoji: folderEmoji(folder), detail: reason, hint: t('Suggested: {reason}. Enter on the video does the same.', { reason }), onClick: () => void fileSuggested([video]) }]
  }
  // Each video into its suggested folder (Enter, the ✦ line), with Undo. Those without one stay.
  async function fileSuggested(videos: FeedVideo[]) {
    const moves = videos.flatMap((video) => {
      const suggestion = suggestionOf(video)
      return suggestion ? [{ video, folderId: suggestion.folderId }] : []
    })
    if (!moves.length) {
      setUndo({ label: videos.length > 1 ? t('No suggestion for these: right-click to pick a folder') : t('No suggestion for this one: right-click to pick a folder') })
      return
    }
    const before = await Promise.all(moves.map(async ({ video, folderId }) => ({ videoId: video.id, place: await moveToFolder(video, folderId) })))
    const folder = folderOf(moves[0].folderId)
    setUndo({
      label: moves.length === 1 && folder ? t('Moved to {name}', { name: `${folderEmoji(folder)} ${folder.name}` }) : plural(moves.length, '{n} video moved', '{n} videos moved'),
      restore: () => {
        setUndo(null)
        void putPlacesBack(before)
      },
    })
  }
  // The picked videos' folder list: the ✦ line sends each to its own suggestion (only when some have one)
  function pickedSuggestedItem(): MenuItem[] {
    const some = pickedVideos.filter((video) => suggestionOf(video)).length
    if (!some) return []
    return [{
      label: t('Each to its suggested folder'),
      icon: WandSparkles,
      detail: some < pickedVideos.length ? plural(some, '{n} has one', '{n} have one') : undefined,
      hint: t('Enter does the same'),
      onClick: () => {
        void fileSuggested(pickedVideos)
        dropPicks()
      },
    }]
  }
  const allIn = (folder: VideoFolder): FeedVideo[] => [...videosIn(folder.id), ...foldersIn(folder.id).flatMap(allIn)]
  // Playlists, each at the top or in one of your own folders (one deleted or a channel's: the top).
  // Only in To watch with all follows: it's your own list, not a channel's.
  const playlists = (list === 'towatch' || list === 'rewatch') && shownChannel === 'all' ? feed?.playlists ?? [] : []
  const placeOf = (playlist: VideoPlaylist) => {
    const folder = folders.find((other) => other.id === playlist.folderId)
    return folder && !topFolder(folder)?.channel ? folder.id : null
  }
  const playlistsIn = (folderId: string | null) => playlists.filter(({ playlist }) => placeOf(playlist) === folderId)
  const allPlaylistsIn = (folder: VideoFolder): typeof playlists => [...playlistsIn(folder.id), ...foldersIn(folder.id).flatMap(allPlaylistsIn)]
  // What the search keeps: each playlist with its matching videos, none left = it doesn't show
  const foundLists = (some: typeof playlists) => some
    .map(({ playlist, videos: episodes }) => ({ playlist, videos: episodes.filter((video) => found(video, playlist)) }))
    .filter(({ playlist, videos: episodes }) => !searching || episodes.length || nameHit(playlist.name))
  // A folder, then what's in it when it's open: its sub-folders, its playlists, then its videos,
  // oldest on top like a playlist. Only in To watch, empty ones too, or a new folder couldn't be
  // reached. Its count is its own videos and playlists ("3 videos · 1 playlist", "1 playlist"); its
  // "new" also counts its playlists' new videos.
  // A folder of yours whose videos, playlists and sub-folders all come from one channel: that
  // channel's picture (none when empty, mixed, or no picture is known; never Rewatch or a channel's)
  function folderPicture(folder: VideoFolder, inside: FeedVideo[], lists: typeof playlists) {
    if (folder.id === REWATCH || topFolder(folder)?.channel) return null
    const all = [...inside, ...lists.flatMap(({ videos: episodes }) => episodes)]
    const channels = new Set(all.map(channelKey))
    if (channels.size !== 1) return null
    const [only] = channels
    return follows?.find((follow) => channelKey(follow) === only)?.icon ?? all.find((video) => video.channelIcon)?.channelIcon ?? null
  }

  // top: dragged among the Rewatch list's parts. heading: a pinned heading of To watch's column
  // layout (always open, its key in the column).
  function folderRows(folder: VideoFolder, depth: number, top = false, heading?: string): ReactNode[] {
    const inside = allIn(folder).filter((video) => found(video))
    const lists = foundLists(allPlaylistsIn(folder))
    // Searching: only a folder with a match, or whose name matches
    if (searching && !inside.length && !lists.length && !folderHit(folder.id)) return []
    const picture = folderPicture(folder, inside, lists)
    const newInPlaylists = lists.flatMap(({ videos: episodes }) => episodes).filter(tagNew).length
    const countText = lists.length
      ? [inside.length ? plural(inside.length, '{n} video', '{n} videos') : '', plural(lists.length, '{n} playlist', '{n} playlists')].filter(Boolean).join(' · ')
      : undefined
    const open = heading ? true : isOpen(folder.id)
    return [
      <FoldRow
        key={folder.id}
        id={folder.id}
        drop={{ folder: folder.id, channel: topFolder(folder)?.channel ?? undefined, open: folder.id }}
        icon={
          picture ? (
            <span className="video-folder-picture">
              <ChannelPicture src={picture} />
              <span className="video-folder-badge"><Folder size={10} /></span>
            </span>
          ) : (
            <span className="video-follow-icon video-folder-icon">{folder.id === REWATCH ? <Repeat size={15} /> : <Folder size={15} />}</span>
          )
        }
        title={folderName(folder)}
        count={inside.length}
        countText={countText}
        newest={[...inside].sort((a, b) => b.published - a.published)[0]}
        newCount={inside.filter(tagNew).length + newInPlaylists}
        open={open}
        depth={depth}
        onToggle={() => toggleGroup(folder.id)}
        onMenu={(x, y) => setFolderMenu({ folder, x, y })}
        {...(top ? topDrag(folder.id) : {})}
        card={{ videos: [...inside, ...lists.flatMap(({ videos: episodes }) => episodes)], playlists: lists.length }}
        heading={heading}
      />,
      ...(heading ? contents(depth) : open ? contents(depth + 1) : []),
    ]
    function contents(level: number) {
      return [
        ...inColumnOrder(folder.id, foldersIn(folder.id)).flatMap((sub) => folderRows(sub, level)),
        ...playlistsIn(folder.id).flatMap((entry) => playlistRows(entry, level)),
        ...foundRows(videosIn(folder.id).reverse(), level),
      ]
    }
  }
  // A playlist's row, then its videos in the chosen order when it's open (its watched videos stay in
  // it). Dragged by its row into your own folders.
  function playlistRows({ playlist, videos: episodes }: (typeof playlists)[number], depth: number, top = false, heading?: string): ReactNode[] {
    // Searching: its matching videos (all when its name or folder matches); its counts stay whole
    const shownEpisodes = episodes.filter((video) => found(video, playlist))
    if (searching && !shownEpisodes.length && !nameHit(playlist.name) && !folderHit(placeOf(playlist))) return []
    const open = heading ? true : isOpen(playlist.id)
    const nextUp = episodes.find((video) => !video.watched)
    // In Rewatch: when one of its videos was last watched
    const inRewatch = !!playlist.folderId && rewatchIds.has(playlist.folderId)
    const lastAt = inRewatch ? Math.max(0, ...episodes.map((video) => video.watchedAt ?? 0)) : 0
    const watchedCount = t('{watched} of {total} watched', { watched: episodes.filter((video) => video.watched).length, total: episodes.length })
    return [
      <FoldRow
        key={playlist.id}
        id={playlist.id}
        // Dimmed when it doesn't check for new videos (an old, finished one)
        icon={
          <span
            className={playlist.keepChecking ? 'video-follow-icon video-folder-icon' : 'video-follow-icon video-folder-icon not-checking'}
            title={playlist.keepChecking ? t('Checks for new videos once a day') : t('Doesn’t check for new videos')}
          >
            <ListVideo size={15} />
          </span>
        }
        title={playlist.name}
        logo={<VideoLogo platform="youtube" />}
        count={episodes.length}
        countText={lastAt ? `${watchedCount} · ${lastWatchedText(lastAt)}` : watchedCount}
        newCount={episodes.filter(tagNew).length}
        open={open}
        depth={depth}
        onToggle={() => toggleGroup(playlist.id)}
        onMenu={(x, y) => setPlaylistMenu({ playlist, x, y })}
        heading={heading}
        {...(top
          ? topDrag(playlist.id, { from: placeOf(playlist), move: (folderId) => changePlaylist(playlist.id, { folderId }) })
          : { onPointerDown: (e: React.PointerEvent<HTMLElement>) => dragPlaylist(e, playlist.id, placeOf(playlist), openRow) })}
        card={{ videos: episodes, thumbnail: episodes[0]?.thumbnail }}
        actions={
          <>
            <button
              className={`video-row-action${playlist.newestFirst ? ' on' : ''}`}
              aria-pressed={!!playlist.newestFirst}
              title={orderButtonTitle(playlist)}
              onClick={() => void changePlaylist(playlist.id, { newestFirst: !playlist.newestFirst })}
            >
              <ArrowDownUp size={16} />
            </button>
            <button
              className="video-row-action"
              disabled={!nextUp}
              title={nextUp ? t('Play the next video') : t('Nothing to watch')}
              onClick={() => {
                if (!nextUp) return
                playVideo(nextUp, playlist.id)
                void markOpened(nextUp.id)
              }}
            >
              <Play size={16} />
            </button>
          </>
        }
      />,
      ...(open ? shownEpisodes.map((video) => <VideoRow key={`${playlist.id} ${video.id}`} video={video} isNew={tagNew(video)} depth={heading ? depth : depth + 1} playlistId={playlist.id} lastWatched={inRewatch} toQueue={toQueue(video, true)} pick={pickOf(video, playlist.id)} onMenu={(x, y) => setMoving({ video, x, y, episode: true })} onOpenRow={openRow} />) : []),
    ]
  }
  // A channel's row, then what's in it when it's open: its sub-folders, then the rest of its videos
  function channelRows(id: string, key: string, shown: { name: string; icon: string | null; platform: FeedVideo['platform'] }, group: FeedVideo[], subs: VideoFolder[], menu = true, heading?: string) {
    // Searching: only with a match, counting the matches (a sub-folder's are in group too)
    const matches = group.filter((video) => found(video))
    if (searching && !matches.length && !subs.some((sub) => folderRows(sub, 1).length)) return []
    const open = heading ? true : isOpen(id)
    const inner = heading ? 0 : 1 // under a heading: not indented
    return [
      <VideoGroup
        key={`group-${id}`}
        id={id}
        channelKey={key}
        {...shown}
        videos={matches}
        open={open}
        newCount={matches.filter(tagNew).length}
        onToggle={() => toggleGroup(id)}
        onMenu={menu ? (x, y) => void followOf(key).then((follow) => setChannelMenu({ key, openId: id, x, y, follow })) : undefined}
        heading={heading}
      />,
      ...(open
        ? [
            ...subs.flatMap((sub) => folderRows(sub, inner)),
            ...foundRows(group.filter((video) => !video.folderId).reverse(), inner),
          ]
        : []),
    ]
  }
  // A chosen channel shows all its videos, wherever they are. So does the plain list for those in a
  // channel's sub-folders: these only exist in the channel's row.
  const mainVideos = (videos ?? []).filter((video) => shownChannel !== 'all' || list === 'watched' || !inOwnFolder(video))
  const channelFolders = (key: string) => folders.filter((folder) => folder.channel === key)
  // One shared Queue at the top of To watch and of Rewatch (user, 2026-11-18: not one per list), in
  // its order; folders and playlists also keep theirs (loose ones in To watch only show here). Holds
  // To watch's videos (the chosen follow's, its playlists only with All follows), Music's (user,
  // 2026-11-18: they only show here while queued; tagged with the music note) and Rewatch's (tagged
  // rewatch). In To watch, Rewatch's only with All follows and unless switched off (More menu).
  function queueCandidates() {
    const where = new Map<string, { video: FeedVideo; playlist?: VideoPlaylist; rewatch?: boolean }>()
    if (!feed || !showQueue || (list !== 'towatch' && list !== 'rewatch')) return where
    const allFollows = shownChannel === 'all'
    const withRewatch = list === 'rewatch' || (allFollows && queueRewatch)
    for (const video of feed.toWatch) if (allFollows || video.followId === shownChannel) where.set(video.id, { video })
    if (withRewatch) for (const video of feed.rewatch) if (!where.has(video.id)) where.set(video.id, { video, rewatch: true })
    if (allFollows) for (const video of feed.music) if (!where.has(video.id)) where.set(video.id, { video })
    for (const { playlist, videos: episodes } of feed.playlists) {
      const ofRewatch = !!playlist.folderId && rewatchIds.has(playlist.folderId)
      if (!allFollows || (ofRewatch && !withRewatch)) continue
      for (const video of episodes) if (!where.has(video.id)) where.set(video.id, { video, playlist, rewatch: ofRewatch })
    }
    return where
  }
  const candidates = queueCandidates()
  const queued = queue.flatMap(({ id }) => {
    const entry = candidates.get(id)
    return entry && !entry.video.watched && !entry.video.gone ? [entry] : []
  })
  // The Queue's videos the search keeps (⏭ still goes through the whole Queue)
  const queuedShown = queued.filter(({ video, playlist }) => found(video, playlist))
  // A video the Queue would show, not in it yet, can be dragged into it (user, 2026-11-18). leaves:
  // it then leaves its place, like a loose To watch video added another way (inQueueOnly).
  function toQueue(video: FeedVideo, episode = false) {
    if (!candidates.has(video.id) || video.watched || video.gone || queue.some((entry) => entry.id === video.id)) return undefined
    return { leaves: list === 'towatch' && !episode && !video.folderId }
  }
  // ⏭ from a Queue row goes on in the order shown once it plays: opened, it goes first (the others
  // after it as they are), except music, which keeps its place (videoPlayer.ts)
  const queueAfter = (video: FeedVideo) => (video.music ? queued.slice(queued.findIndex((entry) => entry.video === video) + 1) : queued.filter((entry) => entry.video !== video))
  // The Rewatch list's order (step 3, user: Rewatch stays one block): the Queue and Rewatch, then
  // inside Rewatch its folders and playlists (its loose videos stay at its bottom). One saved order
  // for both (videoSections.ts).
  const rewatchTop = inOrder(savedRewatchOrder, list === 'rewatch' ? ['queue', 'rewatch'] : []) // i18n-ok
  const rewatchInner = inOrder(savedRewatchOrder, list === 'rewatch'
    ? [...foldersIn(REWATCH).map((folder) => folder.id), ...playlistsIn(REWATCH).map(({ playlist }) => playlist.id)]
    : [])
  // Pressed and dragged to another place there (videoDrag.ts). item: a playlist, which can also go
  // into a folder dropped onto.
  function topDrag(key: string, item?: { from: string | null; move: (folderId: string) => Promise<void> }) {
    if (list !== 'rewatch') return {}
    const topGroup = rewatchInner.includes(key) ? 'rewatch' : undefined // i18n-ok
    const into = item && { from: item.from, move: item.move, open: openRow }
    const save = (next: string[]) => saveSectionOrder('rewatch', next)
    return { top: key, topGroup, onPointerDown: (e: React.PointerEvent<HTMLElement>) => dragTop(e, key, [...rewatchTop, ...rewatchInner], { save, group: topGroup, into }) }
  }
  // A section's header, then what's in it when it's open (user, 2026-11-18; each its own, 2026-11-28):
  // the Queue in the list, Rewatch in its own list. Empty: still shown, folded and dimmed, somewhere
  // to drop (the Queue's header takes videos); searching: only with a match. counted: the videos its
  // header counts. inside: only called when open, so folded rows can't be picked.
  function sectionRows(id: string, name: SectionName, icon: ReactNode, title: string, empty: boolean, inside: () => ReactNode[], counted: FeedVideo[], fold: { open: boolean; toggle: () => void }): ReactNode[] {
    if (searching && empty) return []
    const color = sectionColor(name)
    const open = fold.open && !empty
    return [
      <FoldRow
        key={id}
        id={id}
        icon={<span className="video-section-icon">{icon}</span>}
        title={title}
        count={counted.length}
        newCount={id === 'queue' ? 0 : counted.filter(tagNew).length}
        open={open}
        onToggle={() => (searching ? foldForSearch(id) : fold.toggle())}
        queueHead={id === 'queue'}
        {...topDrag(name)}
        section={color}
        empty={empty}
      />,
      <Section key={`${id}-in`} color={color}>
        {open ? inside() : null}
      </Section>,
    ]
  }
  // Its videos at the list's left edge, like the sections below. Switched off (⋯): no section.
  function queueRows(): ReactNode[] {
    const id = 'queue'
    if (!showQueue || (list !== 'towatch' && list !== 'rewatch')) return []
    return sectionRows(id, 'queue', <ListStart size={20} />, t('Queue'), !queuedShown.length, queueInside, queuedShown.map(({ video }) => video), { open: queueOpen, toggle: () => setQueueFolded(!queueFolded) })
  }
  function queueInside() {
    const id = 'queue'
    return queuedShown.map(({ video, playlist, rewatch: ofRewatch }) => (
      <VideoRow
        key={`${id} ${video.id}`}
        video={video}
        isNew={false}
        playlistId={playlist?.id}
        queued={id}
        ofRewatch={ofRewatch}
        from={playlist?.name}
        after={queueAfter(video).map((entry) => ({ video: entry.video, playlistId: entry.playlist?.id }))}
        pick={pickOf(video, playlist?.id, id)}
        onMenu={(x, y) => setMoving({ video, x, y, episode: !!playlist })}
        onOpenRow={openRow}
      />
    ))
  }
  // On the right (queueRight, mockup video-column-variants.html "Chosen"): its header, its videos as
  // small rows, and where to drop more. Never folds. Its own scrolling list (videoDrag.ts QUEUE_COLUMN).
  // On top (onTop, mockup video-topics-8.html): pinned above the list, its videos as small cards side
  // by side (useQueueTopFit), where to drop more said in its header.
  function queueColumn(onTop = false) {
    const hint = !searching && t('Drag a video here to queue it')
    return (
      <ul ref={onTop ? queueTopRef : undefined} className={`video-list video-queue-column${onTop ? ' video-queue-top' : ''}`}>
        <li className="video-queue-head" data-queue-head="">
          <span className="video-toc-icon video-toc-queue"><ListStart size={18} /></span>
          <span className="video-text">
            <span className="video-title">{t('Queue')}</span>
            <span className="video-meta">{plural(queuedShown.length, '{n} video', '{n} videos')}</span>
          </span>
          {onTop && hint && <span className="video-queue-hint">{hint}</span>}
        </li>
        {queueInside()}
        {!onTop && hint && <li className="video-queue-drop">{hint}</li>}
      </ul>
    )
  }
  // As a list: what's in Rewatch, like an open folder's (as a section: in To watch's column, tocParts)
  const rewatch = folders.find((folder) => folder.id === REWATCH)
  const rewatchList = list === 'rewatch' && rewatch
    ? [
        ...rewatchInner.flatMap((key) => {
          const folder = foldersIn(REWATCH).find(({ id }) => id === key)
          const entry = playlistsIn(REWATCH).find(({ playlist }) => playlist.id === key)
          return folder ? folderRows(folder, 0, true) : entry ? playlistRows(entry, 0, true) : []
        }),
        ...foundRows(videosIn(REWATCH).reverse(), 0),
      ]
    : []
  // A folder or playlist's videos to start over: those watched or opened
  const startOverIds = (episodes: FeedVideo[]) => episodes.filter((video) => video.watched || video.opened).map((video) => video.id)
  const folderStartOver = (folder: VideoFolder) => startOverIds([...allIn(folder), ...allPlaylistsIn(folder).flatMap(({ videos: episodes }) => episodes)])
  // A video's own item: added at the bottom, or taken out (grayed for what can't go on: watched,
  // no longer available)
  function queueVideoItem(video: FeedVideo): MenuItem {
    if (queue.some((entry) => entry.id === video.id)) return { label: t('Remove from queue'), icon: ListX, onClick: () => leaveQueue([video.id]) }
    const why = video.watched ? t('Already watched') : video.gone ? t('No longer available') : undefined
    return { label: t('Add to queue'), icon: ListPlus, disabled: !!why, hint: why, onClick: () => addToQueue(video.id) }
  }
  // A video's "Open in browser", only here since its row's ↗ went (user, 2026-11-30); none once it's gone from the site
  function openVideoItem(video: FeedVideo): MenuItem[] {
    if (video.gone) return []
    return [{ label: t('Open in browser'), icon: ExternalLink, onClick: () => { openLink(video.url); void markOpened(video.id) } }]
  }
  // One switch for both lists (grayed in Watched and Music)
  const queueItem = (inList: boolean): MenuItem => ({
    label: t('Queue'),
    icon: ListStart,
    checked: showQueue,
    disabled: !inList,
    hint: !inList ? t('Only in To watch and Rewatch') : queueRight ? t('Videos to go on with, beside the list') : t('Videos to go on with, at the top of the list'),
    onClick: () => setShowQueue(!showQueue),
  })
  const queueRewatchItem: MenuItem = {
    label: t('Rewatch items in the queue'),
    icon: Repeat,
    checked: queueRewatch,
    disabled: list !== 'towatch' || !showQueue || shownChannel !== 'all',
    hint: list !== 'towatch' ? t('Only in To watch') : !showQueue ? t('Queue hidden') : shownChannel !== 'all' ? t('Only with All follows') : t('Rewatch’s videos in To watch’s queue too'),
    onClick: () => setQueueRewatch(!queueRewatch),
  }
  // A channel's waiting screen at its videos' start (the player's ⏩, DECISIONS.md "VOD start skip"):
  // the same switch as in its follow window, and forgetting what it learned. Followed channels only.
  const startSkipItems = (follow: VideoFollow | undefined): MenuItem[] => [
    {
      label: t('Skip the waiting screen by itself'),
      icon: ChevronsRight,
      divider: true,
      checked: !!follow?.autoSkip,
      disabled: !follow || !!follow.music,
      hint: !follow ? t('Only for followed channels') : follow.music ? t('Not for music videos') : !follow.startLooks?.length ? t('Once it has learned the waiting screen: until then the skip button shows') : undefined,
      onClick: () => follow && void setFollowStartSkip(follow.id, { autoSkip: !follow.autoSkip }),
    },
    {
      label: t('Forget waiting screen'),
      icon: Eraser,
      disabled: !follow?.startLooks?.length,
      hint: !follow ? t('Only for followed channels') : !follow.startLooks?.length ? t('Nothing learned yet') : undefined,
      onClick: () => follow && void setFollowStartSkip(follow.id, { startLooks: [] }),
    },
  ]
  const startOverItem = (ids: string[]): MenuItem => ({
    label: t('Start over'),
    icon: RotateCcw,
    disabled: !ids.length,
    hint: ids.length ? undefined : t('Nothing watched yet'),
    onClick: () => void startOver(ids),
  })
  // A flat list, so a video stays the same item whether it's in a group or not. Music has no
  // channel sub-folders (its videos only go in Music's own folders).
  // A loose video in To watch's Queue shows only there (user: not twice); in a folder or playlist it
  // stays in place too (their order matters)
  const inQueueOnly = new Set(list === 'towatch' ? queued.flatMap(({ video, playlist, rewatch: ofRewatch }) => (playlist || ofRewatch || video.folderId ? [] : [video.id])) : [])
  function videoRows(source: FeedVideo[]) {
    const shown = source.filter((video) => !inQueueOnly.has(video.id))
    const groups = (grouping ? byChannel(shown) : shown.map((video) => [video]))
      .map((group) => ({ group, subs: grouping && list !== 'music' ? channelFolders(channelKey(group[0])) : [] }))
    // The videos shown on their own row (not in a channel's): one list for ⏭
    const loose = groups.flatMap(({ group, subs }) => (group.length === 1 && !subs.length ? group : []))
    return groups.flatMap(({ group, subs }) => videoGroupRows(group, subs, loose))
  }
  function videoGroupRows(group: FeedVideo[], subs: VideoFolder[], loose: FeedVideo[]) {
    const key = channelKey(group[0])
    if (group.length === 1 && !subs.length) return found(group[0]) ? [videoRow(group[0], loose)] : []
    const { followId, channel: name, channelIcon: icon, platform } = group[0]
    return channelRows(followId, key, { name, icon, platform }, group, subs, list !== 'music')
  }
  // ---------- To watch: the column and the list by month ----------
  // (DECISIONS.md "To watch, folders and suggestions", mockup video-topics-8.html.) The column picks
  // what the list shows (storedFilter); the list is by month added, newest first. All = every video
  // to watch but Rewatch's, Music's and the playlists' (each has its own line).
  const towatchBase = toc ? (feed?.toWatch ?? []).filter((video) => !inQueueOnly.has(video.id)) : []
  const songs = toc ? feed?.music ?? [] : []
  const folderOf = (id: string | null) => allFolders.find((folder) => folder.id === id)
  // This folder or one inside it
  function isInside(folderId: string | null, ancestor: string) {
    for (let folder = folderOf(folderId); folder; folder = folderOf(folder.parentId)) if (folder.id === ancestor) return true
    return false
  }
  // Your own folders at the top (those in the old Added by you too), in the order dragged
  const topFolders = [...foldersIn(null), ...foldersIn(ADDED)]
  const topOrder = inOrder(savedOrder, topFolders.map((folder) => folder.id))
  // A folder as menus and windows name it: its emoji and name (Rewatch and Music: their name)
  const placeLabel = (folder: VideoFolder | undefined) =>
    !folder ? '' : folder.id === MUSIC ? t('Music') : builtIn(folder.id) ? folderName(folder) : `${folderEmoji(folder)} ${folder.name}`
  const newFolderInside = (folder: VideoFolder) => setNaming({ parentId: folder.id, sub: true })
  // One level up (out of Rewatch: to the top). At the top it lands just after the folder it was in.
  function moveOut(folder: VideoFolder) {
    const parent = folderOf(folder.parentId)
    if (!parent) return
    const to = parent.id === REWATCH || parent.parentId === ADDED ? null : parent.parentId
    if (to === null && parent.id !== REWATCH) {
      const next = topOrder.filter((id) => id !== folder.id)
      next.splice(next.indexOf(parent.id) + 1, 0, folder.id)
      void saveSectionOrder('towatch', next)
    }
    void moveFolder(folder.id, to)
  }
  // The channels with sub-folders (from before folders were your own): under a line with the
  // channel's name, until they become your own folders (step 3)
  const channelTops = [...new Set(allFolders.filter((folder) => !folder.parentId && folder.channel).map((folder) => folder.channel!))]
  const channelOf = (key: string) => {
    const follow = follows?.find((one) => channelKey(one) === key)
    const video = [...towatchBase, ...songs].find((one) => channelKey(one) === key)
    return { name: follow?.name ?? video?.channel ?? key, icon: follow?.icon ?? video?.channelIcon ?? null }
  }
  // The channels of what's to watch, the latest added first (user, 2026-12-08)
  const channelList = [...new Map([...towatchBase, ...songs].sort((a, b) => b.addedAt - a.addedAt).map((video) => [channelKey(video), video])).values()]
  const columnFolderIds = new Set(allFolders.filter((folder) => !builtIn(folder.id)).map((folder) => folder.id))
  const filterOk = (key: string) =>
    key === 'all' || key === 'sort' || key === 'rewatch' || (key === 'music' && anyMusic) ||
    (key.startsWith('f:') && columnFolderIds.has(key.slice(2))) ||
    (key.startsWith('cf:') && channelTops.includes(key.slice(3))) ||
    (key.startsWith('c:') && channelList.some((video) => channelKey(video) === key.slice(2))) ||
    (key.startsWith('p:') && !!feed?.playlists.some(({ playlist }) => playlist.id === key.slice(2)))
  // Before the list loads, keep what was picked (it isn't known yet whether it's still there)
  const filter = !feed || filterOk(storedFilter) ? storedFilter : 'all'
  const unsorted = (video: FeedVideo) => !video.folderId || video.folderId === ADDED
  function filterVideos(key: string): FeedVideo[] {
    if (key === 'sort') return towatchBase.filter(unsorted)
    if (key === 'rewatch') return feed?.rewatch ?? []
    if (key === 'music') return songs
    if (key.startsWith('f:')) {
      // A folder in Rewatch or Music holds videos of that list
      const id = key.slice(2)
      const from = isInside(id, REWATCH) ? feed?.rewatch ?? [] : isInside(id, MUSIC) ? songs : towatchBase
      return from.filter((video) => !!video.folderId && isInside(video.folderId, id))
    }
    if (key.startsWith('cf:')) return towatchBase.filter((video) => !!video.folderId && topFolder(folderOf(video.folderId))?.channel === key.slice(3))
    if (key.startsWith('c:')) return [...towatchBase, ...songs].filter((video) => channelKey(video) === key.slice(2))
    return towatchBase
  }
  const playlistShown = filter.startsWith('p:') ? feed?.playlists.find(({ playlist }) => playlist.id === filter.slice(2)) : undefined
  const months = toc && !playlistShown ? byMonth(filterVideos(filter).filter((video) => found(video))) : []
  const monthOrder = months.flatMap((month) => month.videos) // ⏭ goes on through the months
  function filteredRows(): ReactNode[] {
    if (playlistShown) return playlistRows(playlistShown, 0, false, playlistShown.playlist.id)
    return months.flatMap((month) => [
      <FoldRow
        key={`month ${month.key}`}
        id={`month ${month.key}`}
        heading={month.key}
        icon={<span className="video-toc-icon"><CalendarDays size={18} /></span>}
        title={monthLabel(month.key)}
        count={month.videos.length}
        newCount={0} // months don't say "N new" (user, 2026-12-08): the blue dots do
        open
      />,
      ...month.videos.map((video) => videoRow(video, monthOrder)),
    ])
  }
  // The Queue on top of the list, when it isn't on a side (set so, or the window too narrow)
  const queueTop = toc && showQueue && !queueRight && (!searching || queuedShown.length > 0)
  const queueTopRef = useRef<HTMLUListElement>(null)
  useQueueTopFit(queueTopRef, queueTop ? `${layout} ${queuedShown.length}` : '')
  const tocRows = toc ? filteredRows() : []
  // One line of the column: a click shows what it holds
  function columnLine(key: string, icon: ReactNode, label: string, videos: FeedVideo[], more: {
    depth?: number
    drop?: { folder: string; channel?: string } // a video dragged onto it goes there ('': out of its folder)
    reorder?: (e: React.PointerEvent<HTMLElement>) => void
    nest?: string // a folder dragged onto it goes inside this one (videoDrag.ts dragFolder)
    onMenu?: (x: number, y: number) => void
    caret?: { open: boolean; toggle: () => void } // folders inside: shown or not
    count?: number
  } = {}) {
    return (
      <button
        key={key}
        className={`video-toc-line${filter === key ? ' lit' : ''}`}
        style={more.depth ? { paddingLeft: 8 + more.depth * 14 } : undefined}
        data-key={key}
        data-drop-folder={more.drop?.folder}
        data-drop-channel={more.drop ? more.drop.channel ?? '' : undefined}
        data-nest={more.nest}
        onPointerDown={more.reorder}
        onClick={() => setFilter(key)}
        onContextMenu={more.onMenu && ((e) => {
          e.preventDefault()
          more.onMenu!(e.clientX, e.clientY)
        })}
      >
        {icon}
        <span className="video-toc-name">{label}</span>
        <span className="video-toc-count">
          {videos.some(tagNew) && <span className="video-toc-dot" title={t('New videos')} />}
          {decimal(more.count ?? videos.length, 0)}
          {more.caret && (
            <span
              className={`video-toc-caret${more.caret.open ? '' : ' closed'}`}
              role="button"
              title={more.caret.open ? t('Hide the folders inside') : t('Show the folders inside')}
              onClick={(e) => {
                e.stopPropagation()
                more.caret!.toggle()
              }}
            >
              <ChevronDown size={14} />
            </span>
          )}
        </span>
      </button>
    )
  }
  const folderIconBox = (folder: VideoFolder) => <span className="video-toc-icon video-toc-emoji">{folderEmoji(folder)}</span>
  // How many levels a folder takes with those inside it (shown or not)
  const folderHeight = (folder: VideoFolder): number =>
    1 + Math.max(0, ...allFolders.filter((other) => other.parentId === folder.id).map(folderHeight))
  // A folder dragged onto another's line (step 3d, user 2026-12-09): not into itself or one inside
  // it, nor where it already is, nor Music's; 3 levels at most with what's inside it (else it's
  // just reordered). Rewatch's line takes it too.
  function canNestInto(folder: VideoFolder, target: string) {
    if (target === folder.parentId || isInside(target, folder.id) || isInside(target, MUSIC)) return false
    return (target === REWATCH ? 0 : folderLevel(allFolders, target)) + folderHeight(folder) <= MAX_LEVELS
  }
  // Last inside its new folder (that level saved whole: those never dragged have no place yet),
  // which opens to show it
  function nestInto(folder: VideoFolder, target: string) {
    const name = target === REWATCH ? 'rewatch' : 'towatch' // i18n-ok
    const inside = inColumnOrder(target, allFolders.filter((other) => other.parentId === target && other.id !== folder.id && !other.channel))
    const saved = (name === 'rewatch' ? savedRewatchOrder : savedOrder).filter((id) => id !== folder.id)
    void saveSectionOrder(name, withLevelOrder(saved, [...inside.map((other) => other.id), folder.id]))
    setClosedFolders(closedFolders.filter((id) => id !== target))
    void moveFolder(folder.id, target)
  }
  // A folder's line, then those inside it when shown (one step right per level), in a block of their
  // own that's dragged as one (videoDrag.ts dragFolder). data-parent: its level ('': the top).
  function folderLines(folder: VideoFolder, depth: number, channel?: string): ReactNode[] {
    const inside = inColumnOrder(folder.id, allFolders.filter((other) => other.parentId === folder.id))
    const open = !closedFolders.includes(folder.id)
    const toggle = () => setClosedFolders(open ? [...closedFolders, folder.id] : closedFolders.filter((id) => id !== folder.id))
    const ofMusic = isInside(folder.id, MUSIC)
    // Music's folders stay as they are (only songs go there); a channel's old ones until converted
    const moves = !channel && !ofMusic
    const orderName = folder.parentId === REWATCH ? 'rewatch' : 'towatch' // i18n-ok
    const reorder = moves
      ? (e: React.PointerEvent<HTMLElement>) => dragFolder(e, {
          reorder: (ids) => void saveSectionOrder(orderName, withLevelOrder(orderName === 'rewatch' ? savedRewatchOrder : savedOrder, ids)),
          canNest: (target) => canNestInto(folder, target),
          nest: (target) => nestInto(folder, target),
        })
      : undefined
    const videos = filterVideos(`f:${folder.id}`)
    const ofRewatch = rewatchIds.has(folder.id)
    const level = channel && depth === 1 ? `cf:${channel}` : folder.parentId && folder.parentId !== ADDED ? folder.parentId : ''
    return [
      <div key={`block ${folder.id}`} className="video-toc-block" data-block={folder.id} data-parent={level}>
        {/* In Rewatch: no blue dot, like Rewatch's line (its videos never count). In Music: no drops,
            as songs only move by their menu and other videos can't go there. */}
        {columnLine(`f:${folder.id}`, folderIconBox(folder), folder.name, ofRewatch ? [] : videos, {
          count: videos.length,
          depth,
          drop: ofMusic ? undefined : { folder: folder.id, channel },
          reorder,
          nest: moves ? folder.id : undefined,
          onMenu: (x, y) => setFolderMenu({ folder, x, y }),
          caret: inside.length ? { open, toggle } : undefined,
        })}
        {open && inside.flatMap((sub) => folderLines(sub, depth + 1, channel))}
      </div>,
    ]
  }
  // Rewatch's and Music's folders: under their line, shown or hidden by its arrow (user, 2026-12-09).
  // Rewatch's in the order dragged in its old list or here.
  const music = allFolders.find((folder) => folder.id === MUSIC)
  const builtInFolders = (id: string) => inColumnOrder(id, allFolders.filter((folder) => folder.parentId === id && !folder.channel))
  function builtInCaret(id: string) {
    if (!builtInFolders(id).length) return undefined
    const open = !closedFolders.includes(id)
    return { open, toggle: () => setClosedFolders(open ? [...closedFolders, id] : closedFolders.filter((one) => one !== id)) }
  }
  const builtInLines = (id: string, line: ReactNode) => [
    line,
    ...(closedFolders.includes(id) ? [] : builtInFolders(id).flatMap((folder) => folderLines(folder, 1))),
  ]
  function columnLines(): ReactNode[] {
    const label = (text: ReactNode, key: string) => <div key={`label ${key}`} className="video-toc-label">{text}</div>
    const find = channelFind.trim()
    const channelsShown = channelList.filter((video) => !find || searchMatches(find, [video.channel]) || filter === `c:${channelKey(video)}`)
    return [
      columnLine('all', <span className="video-toc-icon"><Layers size={18} /></span>, t('All|videos'), towatchBase),
      columnLine('sort', <span className="video-toc-icon video-toc-sort"><Inbox size={18} /></span>, t('To sort'), filterVideos('sort'), { drop: { folder: '' } }),
      ...builtInLines(REWATCH, columnLine('rewatch', <span className="video-toc-icon video-toc-rewatch"><Repeat size={18} /></span>, t('Rewatch'), [], {
        count: feed?.rewatch.length ?? 0,
        drop: { folder: REWATCH },
        nest: REWATCH,
        onMenu: (x, y) => rewatch && setFolderMenu({ folder: rewatch, x, y }),
        caret: builtInCaret(REWATCH),
      })),
      ...(anyMusic
        ? builtInLines(MUSIC, columnLine('music', <span className="video-toc-icon"><Music size={18} /></span>, t('Music'), songs, {
            onMenu: (x, y) => music && setFolderMenu({ folder: music, x, y }),
            caret: builtInCaret(MUSIC),
          }))
        : []),
      label(t('Folders'), 'folders'),
      ...topOrder.flatMap((id) => {
        const folder = topFolders.find((one) => one.id === id)
        return folder ? folderLines(folder, 0) : []
      }),
      ...channelTops.flatMap((key) => {
        const { name, icon } = channelOf(key)
        const open = !closedFolders.includes(`cf:${key}`)
        const toggle = () => setClosedFolders(open ? [...closedFolders, `cf:${key}`] : closedFolders.filter((id) => id !== `cf:${key}`))
        return [
          columnLine(`cf:${key}`, <ChannelPicture src={icon} />, name, filterVideos(`cf:${key}`), {
            onMenu: (x, y) => void followOf(key).then((follow) => setChannelMenu({ key, openId: key, x, y, follow, folders: true })),
            caret: { open, toggle },
          }),
          ...(open ? allFolders.filter((folder) => !folder.parentId && folder.channel === key).flatMap((folder) => folderLines(folder, 1, key)) : []),
        ]
      }),
      <button key="new folder" className="video-toc-line video-toc-add" onClick={() => setNaming({ parentId: null })}>
        <span className="video-toc-icon"><FolderPlus size={18} /></span>
        <span className="video-toc-name">{t('New folder')}</span>
      </button>,
      ...(feed?.playlists.length
        ? [
            label(t('Playlists'), 'playlists'),
            ...feed.playlists.map(({ playlist, videos: episodes }) =>
              columnLine(`p:${playlist.id}`, <span className="video-toc-icon"><ListVideo size={18} /></span>, playlist.name, episodes.filter((video) => !video.watched), {
                onMenu: (x, y) => setPlaylistMenu({ playlist, x, y }),
              })),
          ]
        : []),
      // Where each month starts in the list: a click scrolls there
      ...(months.length
        ? [
            label(t('Added'), 'added'),
            ...months.map((month) => (
              <button key={`month ${month.key}`} className="video-toc-line" onClick={() => tocJump(month.key)}>
                <span className="video-toc-icon"><CalendarDays size={18} /></span>
                <span className="video-toc-name">{monthLabel(month.key)}</span>
                <span className="video-toc-count">{decimal(month.videos.length, 0)}</span>
              </button>
            )),
          ]
        : []),
      label(<>{t('Channels')}<span className="video-toc-label-count">{decimal(channelList.length, 0)}</span></>, 'channels'),
      <label key="find" className="video-toc-find">
        <Search size={14} />
        <input value={channelFind} placeholder={t('Find a channel')} spellCheck={false} onChange={(e) => setChannelFind(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setChannelFind('')} />
      </label>,
      ...(channelsShown.length
        ? channelsShown.map((video) => {
            const key = channelKey(video)
            return columnLine(`c:${key}`, <ChannelPicture src={video.channelIcon} />, video.channel, filterVideos(`c:${key}`), {
              onMenu: (x, y) => void followOf(key).then((follow) => setChannelMenu({ key, openId: key, x, y, follow })),
            })
          })
        : [<p key="no channel" className="video-toc-none">{t('No channel')}</p>]),
    ]
  }
  // A channel picked: its name above the list, with the way back to All
  function filterHead() {
    if (!filter.startsWith('c:')) return null
    const key = filter.slice(2)
    const { name, icon } = channelOf(key)
    const shown = filterVideos(filter)
    const places = [...new Set(shown.map((video) => video.folderId).filter((id) => id && id !== ADDED))]
    const place = places.length === 1 ? folderOf(places[0]) : undefined
    const where = place ? t('in {folder}', { folder: place.id === REWATCH ? folderName(place) : `${folderEmoji(place)} ${place.name}` }) : places.length > 1 ? plural(places.length, 'in {n} folder', 'in {n} folders') : ''
    return (
      <div className="video-filter-head">
        <ChannelPicture src={icon} />
        <span className="video-filter-name">{name}</span>
        <span className="video-meta">{[plural(shown.length, '{n} video', '{n} videos'), where].filter(Boolean).join(' · ')}</span>
        <button className="video-filter-back" onClick={() => setFilter('all')}>
          <X size={14} /> {t('All videos')}
        </button>
      </div>
    )
  }
  const musicList = list === 'music' ? [...foldersIn(MUSIC).flatMap((folder) => folderRows(folder, 0)), ...videoRows(mainVideos)] : []
  const watchedList = list === 'watched' ? videoRows(mainVideos) : []
  // The videos counted on Rewatch's header: all of them (searching: the matches)
  const rewatchCounted = list === 'rewatch' && rewatch
    ? [...allIn(rewatch).filter((video) => found(video)), ...foundLists(allPlaylistsIn(rewatch)).flatMap(({ videos: episodes }) => episodes)]
    : []
  // To watch's column layout: the message shows in the list's place, below the Queue on top.
  // Elsewhere, the Queue on the right doesn't count: the message shows beside it.
  const nothingShown = toc
    ? !tocRows.length
    : (queueRight || !queuedShown.length) && !(list === 'rewatch' ? rewatchList : list === 'music' ? musicList : watchedList).length
  const partFold = { open: partOpen, toggle: () => setPartFolded(!partFolded) }
  const queuePart = nothingShown || toc || queueRight ? [] : queueRows()
  // The months' headings, for the column's Added lines
  const [, tocJump] = useTocSpy(pageRef, listRef, months.map((month) => month.key).join(' '))
  // The Rewatch list: the Queue and Rewatch in the order dragged (rewatchTop), those with rows
  const parts = new Map<string, ReactNode[]>(list === 'rewatch'
    ? [
        ['queue', queuePart],
        ['rewatch', sectionRows('part', 'rewatch', <Repeat size={20} />, t('Rewatch'), !rewatchList.length, () => rewatchList, rewatchCounted, partFold)],
      ]
    : [])
  const shownOrder = rewatchTop.filter((key) => parts.get(key)?.length)
  const restPart = list === 'rewatch'
    ? shownOrder.filter((key) => key !== 'queue').flatMap((key) => parts.get(key)!)
    : list === 'music' ? musicList : watchedList
  // In the list, the Queue in its place in the order dragged (queueAt; To watch: on top)
  const queueIndex = shownOrder.indexOf('queue')
  const queueAt = queueIndex > 0 ? shownOrder.slice(0, queueIndex).flatMap((key) => parts.get(key)!).length : 0
  // The Queue's own box (top or side), made before the picked list below: its rows register their
  // picks (pickOf) as they're made, so a video picked there counts too
  const queueBox = queueTop ? queueColumn(true) : queueRight ? queueColumn() : null
  // The picked videos still shown, each once (in the Queue and below: once), in the order shown
  const picked = [...new Map([...pickRows].filter(([key]) => picks.has(key)).map(([, row]) => [row.video.id, row])).values()]
  const pickedVideos = picked.map(({ video }) => video)
  const pickedIds = (some: FeedVideo[]) => some.map((video) => video.id)
  // Enter: the picked videos in To sort, else the one under the mouse, into their suggested folders.
  // True when it did something (the key then does nothing else, e.g. press a focused button).
  enterAction.current = () => {
    const sortable = pickedVideos.filter(inToSort)
    if (sortable.length) {
      void fileSuggested(sortable)
      dropPicks()
      return true
    }
    if (pickedVideos.length) return false
    const row = pageRef.current?.querySelector<HTMLElement>('[data-pick]:hover')
    const hovered = row && pickRows.get(row.dataset.pick!)
    if (!hovered || hovered.episode || !inToSort(hovered.video)) return false
    void fileSuggested([hovered.video])
    return true
  }
  const queuedIds = new Set(queue.map((entry) => entry.id))
  const pickedToQueue = pickedVideos.filter((video) => !queuedIds.has(video.id) && !video.watched)
  const pickedInQueue = pickedVideos.filter((video) => queuedIds.has(video.id))
  const pickedUnwatched = pickedVideos.filter((video) => !video.watched)
  // Delete skips a playlist's videos: they belong to it
  const pickedDeletable = picked.filter(({ episode }) => !episode).map(({ video }) => video)
  const pickedFolders = picked.some(({ episode }) => episode)
    ? t('A playlist’s videos stay in it')
    : pickedVideos.some((video) => video.music) && pickedVideos.some((video) => !video.music)
      ? t('Songs and other videos have different folders')
      : undefined
  // A bar button: the action on the picked videos, then they drop
  // The pick bar too narrow for its buttons' names (a small window, French, many buttons): icons
  // only, names in tooltips. Measured with the names, whenever the window or the buttons change.
  const pickBar = useRef<HTMLDivElement>(null)
  const [pickCompact, setPickCompact] = useState(false)
  const pickButtons = [picked.length > 0, pickedUnwatched.length > 0, pickedToQueue.length > 0, pickedInQueue.length > 0, !pickedFolders, list, t('Delete')].join() // i18n-ok
  useLayoutEffect(() => {
    const bar = pickBar.current
    const place = bar?.parentElement
    if (!bar || !place) return
    const fit = () => {
      const was = bar.classList.contains('compact')
      bar.classList.remove('compact')
      const tooWide = bar.scrollWidth > place.clientWidth - 32 // 16 px free on each side
      if (was) bar.classList.add('compact')
      setPickCompact(tooWide)
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(place)
    return () => watch.disconnect()
  }, [pickButtons])
  const pickName = (name: string) => (pickCompact ? name : undefined)
  const pickAction = (action: () => unknown) => () => {
    void action()
    dropPicks()
  }
  const empty = searching
    ? t('No videos match')
    : (toc && filter === 'rewatch') || list === 'rewatch'
    ? t('Nothing in Rewatch yet. Right-click a playlist, folder or video to move it here.')
    : toc && filter === 'sort'
      ? t('Everything is sorted')
    : toc && filter !== 'all'
      ? t('Nothing here')
    : list === 'music'
      ? t('No new songs. New videos of music channels show here.')
      : !follows?.length && !anyVideos ? t('No follows yet') : list === 'towatch' ? t('Nothing to watch') : t('No watched videos yet')

  // Nothing to show: placeholder rows while the first check runs, else why it's empty
  const emptyNote = !feed || !nothingShown ? null : checking && list === 'towatch' && follows?.length ? (
    <ul className={listClass}>
      {[0, 1, 2].map((row) => (
        <li key={row} className="video-row">
          <span className="video-thumb skeleton" />
          <span className="video-text">
            <span className="skeleton" style={{ width: '70%' }} />
            <span className="skeleton" style={{ width: '35%', height: '0.75em' }} />
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p className="games-empty">{empty}</p>
  )

  return (
    <main className="page games-page" ref={pageRef}>
      {/* As wide as Reminders' month grid in both layouts (the list too, unlike the calendars' lists) */}
      <div className="games wide video-column" ref={columnRef}>
        <div className={`games-views reminders-toolbar video-toolbar calendar-head pinned-bar${videoLifted ? ' over-list' : ''}`}>
          <FillSwitch
            className="video-list-switch"
            options={[
              // Music's new songs count here too: Music is a line of To watch's column now
              { value: 'towatch', label: <>{t('To watch')}<ListCount count={(feed?.newToWatch ?? 0) + (feed?.newMusic ?? 0)} /></> },
              { value: 'watched', label: t('Watched|list') },
            ]}
            value={list}
            onChange={setList}
            label={t('Show')}
          />
          {list === 'watched' && !!listFollows?.length && (
            <select
              className="video-channel-filter"
              value={shownChannel}
              onChange={(e) => setChannel(e.target.value)}
            >
              <option value="all">{t('All follows')}</option>
              {listFollows.map((follow) => (
                <option key={follow.id} value={follow.id}>{follow.name}</option>
              ))}
            </select>
          )}
          <div className="reminders-tools">
            <button className={`reminders-refresh${search !== null ? ' on' : ''}`} aria-pressed={search !== null} title={t('Search (Ctrl+F)')} onClick={() => setSearch(search === null ? '' : null)}>
              <Search size={15} />
            </button>
            <button className="reminders-refresh" disabled={checking || (!follows?.length && !feed?.playlists.length)} title={t('Check for new videos')} onClick={() => void checkVideosNow()}>
              {checking ? <Spinner label={t('Checking…')} /> : <RefreshCw size={15} />}
            </button>
            <button className="reminders-new" onClick={(e) => openBarMenu('add', e.currentTarget)}>
              <Plus size={15} /> {t('Add')} <ChevronDown size={14} />
            </button>
            <button className="reminders-refresh" disabled={!follows?.length} title={follows?.length ? t('Follows') : t('No follows yet')} onClick={() => setListOpen(true)}>
              <Users size={15} />
            </button>
            <button className="reminders-refresh" title={t('More')} onClick={(e) => openBarMenu('more', e.currentTarget)}>
              <Ellipsis size={15} />
            </button>
            <button className="reminders-refresh" title={t('Video settings')} onClick={() => openSettings('video')}>
              <Settings size={15} />
            </button>
          </div>
          {/* The search row, a line of its own in the pinned bar (user, 2026-11-19, from mockups): only
              the list shown; Escape or ✕ clears and closes it */}
          {search !== null && (
            <div className="game-search-bar video-search">
              <Search size={15} />
              <input
                ref={searchRef}
                value={search}
                autoFocus
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  e.stopPropagation() // the picks stay
                  setSearch(null)
                }}
                placeholder={list === 'rewatch' ? t('Search Rewatch…') : list === 'watched' ? t('Search Watched…') : list === 'music' ? t('Search Music…') : t('Search To watch…')}
                spellCheck={false}
              />
              <button className="game-search-clear" onClick={() => setSearch(null)} title={t('Close search')}>
                <X size={15} />
              </button>
            </div>
          )}
          {/* While a video that can join the Queue is dragged, the bar is a place to drop it: at the
              Queue's end, from anywhere in the list (user, 2026-11-18; videoDrag.ts) */}
          {videoLifted && (
            <div className="video-queue-strip" data-queue-head="">
              <ListPlus size={15} /> {t('Drop here to add to the Queue')}
            </div>
          )}
        </div>
        {pasted && (
          <p className={`games-empty${pasted.busy || pasted.done ? '' : ' error'}`}>
            {pasted.busy ? (
              <span className="loading-line">
                <Spinner size={13} /> {pasted.message}
              </span>
            ) : (
              pasted.message
            )}
          </p>
        )}
        {errors.map((error) => (
          <p key={error} className="games-empty error">{error}</p>
        ))}
        {!queueRight && !toc && emptyNote}
        {/* Switching grid / list: it fades in, like Games' (a new list, so nothing else animates). The
            Queue on the right: the message about the list beside it, in the list's place. */}
        {toc ? (
          // The column at the window's edge, the Queue next to the list (mockup video-topics-8.html):
          // in the page's order, left to right
          <div
            key={`toc ${layout}`}
            className={`video-toc${queueRight ? ' with-queue' : ''}${queueLeft ? ' queue-left' : ''}${queueTop ? ' queue-top' : ''}${columnRight ? ' column-right' : ''} games-tab-in`}
            ref={listRef as RefObject<HTMLDivElement>}
          >
            {!columnRight && <nav className="video-toc-side">{columnLines()}</nav>}
            {queueLeft && queueBox}
            <div className="video-main">
              {queueTop && queueBox}
              {filterHead()}
              {tocRows.length > 0 && <ul className={listClass}>{tocRows}</ul>}
              {emptyNote}
            </div>
            {queueRight && !queueLeft && queueBox}
            {columnRight && <nav className="video-toc-side">{columnLines()}</nav>}
          </div>
        ) : queueRight ? (
          <div key={`split ${layout}`} className="video-split games-tab-in" ref={listRef as RefObject<HTMLDivElement>}>
            <div className="video-main">
              {emptyNote}
              <ul className={listClass}>{restPart}</ul>
            </div>
            {queueBox}
          </div>
        ) : (
          <ul key={layout} className={`${listClass} games-tab-in`} ref={listRef as RefObject<HTMLUListElement>}>{[...restPart.slice(0, queueAt), ...queuePart, ...restPart.slice(queueAt)]}</ul>
        )}
      </div>
      {/* Videos picked: their actions in a bar floating at the bottom of the list, named buttons,
          only those that fit one of them at least; Delete in red, apart (user, 2026-11-25, from mockups) */}
      {picked.length > 0 && !videoLifted && (
        <div className="video-pick-place">
          <div ref={pickBar} className={pickCompact ? 'video-pick-bar compact' : 'video-pick-bar'}>
            <span className="video-pick-count">
              <span className="video-pick-number">{decimal(picked.length, 0)}</span>
              <span className="video-pick-label">{plural(picked.length, 'selected|one video', 'selected|several videos')}</span>
            </span>
            <span className="video-pick-divider" />
            {pickedUnwatched.length > 0 && (
              <button
                title={list === 'music' ? t('Done: remove from Music') : pickName(t('Mark as watched'))}
                onClick={pickAction(() => {
                  const songs = pickedUnwatched.filter((video) => video.music)
                  if (songs.length) void clearWatched(pickedIds(songs))
                  const others = pickedUnwatched.filter((video) => !video.music)
                  if (others.length) void markAllWatched(pickedIds(others))
                })}
              >
                <Check size={15} /> <span className="video-pick-label">{list === 'music' ? t('Done') : t('Mark as watched')}</span>
              </button>
            )}
            {pickedToQueue.length > 0 && (
              <button title={pickName(t('Add to queue'))} onClick={pickAction(() => pickedToQueue.forEach((video) => addToQueue(video.id)))}>
                <ListPlus size={15} /> <span className="video-pick-label">{t('Add to queue')}</span>
              </button>
            )}
            {pickedInQueue.length > 0 && (
              <button title={pickName(t('Remove from queue'))} onClick={pickAction(() => leaveQueue(pickedIds(pickedInQueue)))}>
                <ListX size={15} /> <span className="video-pick-label">{t('Remove from queue')}</span>
              </button>
            )}
            {!pickedFolders && (
              <button
                title={pickName(t('Move to folder'))}
                onClick={(e) => {
                  // Over the bar, starting at the button
                  const bar = pickBar.current!.getBoundingClientRect()
                  setPickFolders({ x: e.currentTarget.getBoundingClientRect().left, y: bar.top - 6 })
                }}
              >
                <FolderInput size={15} /> <span className="video-pick-label">{t('Move to folder')}</span>
              </button>
            )}
            <button
              className="video-pick-delete"
              disabled={!pickedDeletable.length}
              title={pickedDeletable.length ? pickName(t('Delete')) : t('A playlist’s videos stay in it')}
              onClick={() => setDeletingPicks({ videos: pickedDeletable, skipped: pickedDeletable.length < picked.length })}
            >
              <Trash2 size={15} /> <span className="video-pick-label">{t('Delete')}</span>
            </button>
            <span className="video-pick-divider" />
            <button className="video-pick-close" title={t('Deselect all')} onClick={dropPicks}>
              <X size={15} />
            </button>
          </div>
        </div>
      )}
      {adding !== null && <FollowDialog startLink={adding} onClose={() => setAdding(null)} />}
      {addingVideos && <AddVideosDialog places={addPlaces()} start={addStart()} text={addingVideos.text} onAdded={showAddedVideos} onClose={() => setAddingVideos(null)} />}
      {addingPlaylist && <AddPlaylistDialog onAdded={showAdded} onClose={() => setAddingPlaylist(false)} />}
      {listOpen && <FollowsWindow onClose={() => setListOpen(false)} />}
      {barMenu && (
        <ContextMenu
          x={barMenu.x}
          y={barMenu.y}
          alignRight
          onClose={() => setBarMenu(null)}
          items={
            barMenu.kind === 'add'
              ? [
                  { label: t('Add videos'), icon: Plus, onClick: () => setAddingVideos({}) },
                  { label: t('Add a playlist'), icon: ListPlus, onClick: () => setAddingPlaylist(true) },
                  { label: t('Add a follow'), icon: UserPlus, onClick: () => setAdding('') },
                  // In the Rewatch list, it goes there
                  { label: t('New folder'), icon: FolderPlus, divider: true, onClick: () => setNaming({ parentId: list === 'rewatch' ? REWATCH : list === 'music' ? MUSIC : null }) },
                ]
              : [
                  // How the list is laid out first, then what it shows
                  { label: t('Grid'), icon: LayoutGrid, checked: layout === 'grid', onClick: () => setLayout('grid') },
                  { label: t('List'), icon: ListIcon, checked: layout === 'list', onClick: () => setLayout('list') },
                  { ...queueItem(list === 'towatch'), divider: true },
                  queueRewatchItem,
                  // What the list shows now: all follows, or the chosen one
                  {
                    label: t('Mark all as watched'),
                    icon: CheckCheck,
                    divider: true,
                    disabled: list !== 'towatch' || !videos?.length,
                    hint: list !== 'towatch' ? t('Only in To watch') : videos?.length ? undefined : t('Nothing to watch'),
                    onClick: () => setMarkingAll(true),
                  },
                  {
                    label: t('Clear watched videos'),
                    icon: Trash2,
                    disabled: list !== 'watched' || !videos?.length,
                    hint: list !== 'watched' ? t('Only in Watched videos') : videos?.length ? undefined : t('No watched videos yet'),
                    onClick: () => setClearingAll(true),
                  },
                ]
          }
        />
      )}
      {playlistMenu && (
        <ContextMenu
          x={playlistMenu.x}
          y={playlistMenu.y}
          onClose={() => setPlaylistMenu(null)}
          items={[
            // Moving first, then the order (the second line's name depends on the first), checking, starting over, then elsewhere
            { label: t('Move to folder'), icon: FolderInput, submenu: { title: t('Move to folder'), items: playlistFolderItems(playlistMenu.playlist) } },
            { label: t('YouTube’s order'), icon: ListOrdered, divider: true, checked: !!playlistMenu.playlist.youtubeOrder, onClick: () => void changePlaylist(playlistMenu.playlist.id, { youtubeOrder: !playlistMenu.playlist.youtubeOrder }) },
            { label: playlistMenu.playlist.youtubeOrder ? t('Reverse the order') : t('Newest first'), icon: ArrowDownUp, checked: !!playlistMenu.playlist.newestFirst, onClick: () => void changePlaylist(playlistMenu.playlist.id, { newestFirst: !playlistMenu.playlist.newestFirst }) },
            { label: t('Check for new videos once a day'), icon: CalendarClock, divider: true, checked: playlistMenu.playlist.keepChecking, onClick: () => void changePlaylist(playlistMenu.playlist.id, { keepChecking: !playlistMenu.playlist.keepChecking }) },
            ...(playlistMenu.playlist.folderId && rewatchIds.has(playlistMenu.playlist.folderId)
              ? [{ ...startOverItem(startOverIds(playlists.find(({ playlist }) => playlist.id === playlistMenu.playlist.id)?.videos ?? [])), divider: true }]
              : []),
            { label: t('Open in browser'), icon: ExternalLink, onClick: () => openLink(playlistAddress(playlistMenu.playlist)) },
            { label: t('Remove'), icon: Trash2, danger: true, onClick: () => setRemovingPlaylist(playlistMenu.playlist) },
          ]}
        />
      )}
      {removingPlaylist && (
        <Dialog
          request={{
            title: t('Remove {name}?', { name: removingPlaylist.name }),
            message: t('Its videos leave the list. What you watched stays marked.'),
            confirmLabel: t('Remove'),
            danger: true,
            onConfirm: () => void removePlaylist(removingPlaylist.id),
          }}
          onClose={() => setRemovingPlaylist(null)}
        />
      )}
      {folderMenu && (
        <ContextMenu
          x={folderMenu.x}
          y={folderMenu.y}
          onClose={() => setFolderMenu(null)}
          items={
            folderMenu.folder.id === MUSIC
              ? [{ label: t('New folder inside'), icon: FolderPlus, onClick: () => newFolderInside(folderMenu.folder) }]
              : folderMenu.folder.id === REWATCH
              ? [
                  { label: t('New folder inside'), icon: FolderPlus, onClick: () => newFolderInside(folderMenu.folder) },
                  { ...queueItem(true), divider: true },
                  startOverItem(folderStartOver(folderMenu.folder)),
                ]
              : [
                  // The mockup's order (Edit, New folder inside, Move out of …, Delete), with Rewatch's own lines before Delete
                  { label: t('Edit…'), icon: Pencil, onClick: () => setNaming({ folder: folderMenu.folder }) },
                  {
                    label: t('New folder inside'),
                    icon: FolderPlus,
                    disabled: folderLevel(allFolders, folderMenu.folder.id) >= MAX_LEVELS,
                    hint: t('3 levels at most'),
                    onClick: () => newFolderInside(folderMenu.folder),
                  },
                  // Out of its folder, one level up. A folder at the top (or in the old Added by you) can go to Rewatch.
                  // Music's own stay in Music (songs only live in Music's folders).
                  ...(folderMenu.folder.parentId === MUSIC
                    ? []
                    : folderMenu.folder.parentId && folderMenu.folder.parentId !== ADDED
                    ? [{ label: t('Move out of {name}', { name: placeLabel(folderOf(folderMenu.folder.parentId)) }), icon: FolderOutput, divider: true, onClick: () => moveOut(folderMenu.folder) }]
                    : !folderMenu.folder.channel
                      ? [{ label: t('Move to Rewatch'), icon: Repeat, divider: true, onClick: () => void moveFolder(folderMenu.folder.id, REWATCH) }]
                      : []),
                  ...(rewatchIds.has(folderMenu.folder.id) ? [startOverItem(folderStartOver(folderMenu.folder))] : []),
                  { label: t('Delete'), icon: Trash2, danger: true, onClick: () => setDeleting(folderMenu.folder) },
                ]
          }
        />
      )}
      {channelMenu && (
        <ContextMenu
          x={channelMenu.x}
          y={channelMenu.y}
          onClose={() => setChannelMenu(null)}
          items={[
            // Only on a channel's old sub-folders' line: no new channel folders (they become your own, step 3)
            ...(channelMenu.folders ? [{ label: t('New sub-folder'), icon: FolderPlus, onClick: () => setNaming({ parentId: null, sub: true, channel: channelMenu.key, openId: channelMenu.openId }) }] : []),
            ...startSkipItems(channelMenu.follow).map((item, index) => (index === 0 && !channelMenu.folders ? { ...item, divider: false } : item)),
          ]}
        />
      )}
      {moving && (
        <ContextMenu
          x={moving.x}
          y={moving.y}
          onClose={() => setMoving(null)}
          header={{ title: moving.video.title, subtitle: moving.video.channel }} // what was right-clicked, like Mail's
          // Queue, the move to a folder as a side list (like a playlist's and the Board's), then
          // "Open in …" just above the red one, like every menu
          items={moving.episode ? [queueVideoItem(moving.video), ...openVideoItem(moving.video)] : [
            ...suggestedItem(moving.video),
            { ...queueVideoItem(moving.video), divider: true },
            {
              label: t('Move to folder'),
              icon: FolderInput,
              divider: true,
              submenu: { title: t('Move to folder'), items: moveToItems(moving.video) },
            },
            ...openVideoItem(moving.video),
            // Gone for good, on every device, like Clear (adding it again by link brings it back)
            { label: t('Delete'), icon: Trash2, danger: true, onClick: () => void clearWatched([moving.video.id]) },
          ]}
        />
      )}
      {folderPick && (
        // Under the folder button, ending at its right edge
        <ContextMenu x={folderPick.x} y={folderPick.y} alignRight onClose={() => setFolderPick(null)} items={moveToItems(folderPick.video)} />
      )}
      {pickFolders && picked.length > 0 && (
        <ContextMenu
          x={pickFolders.x}
          y={pickFolders.y}
          above
          onClose={() => setPickFolders(null)}
          header={{ title: plural(picked.length, '{n} video', '{n} videos') }}
          items={[
            ...pickedSuggestedItem(),
            ...videoFolderItems(pickedVideos, dropPicks).map((item, index) => (index === 0 && pickedVideos.some(suggestionOf) ? { ...item, divider: true } : item)),
            {
              label: t('New folder…'),
              icon: FolderPlus,
              divider: true,
              onClick: () => {
                setNaming({ parentId: pickedVideos[0].music ? MUSIC : null, videos: pickedVideos })
                dropPicks()
              },
            },
            ...(pickedVideos.some((video) => video.folderId)
              ? [{ label: t('Remove from folder'), icon: FolderOutput, divider: true, onClick: pickAction(() => pickedVideos.filter((video) => video.folderId).forEach((video) => void moveToFolder(video, null))) }]
              : []),
          ]}
        />
      )}
      {naming && (
        <VideoFolderWindow
          // Says where a folder made inside another goes (New folder in Rewatch or Music isn't one: the list it's made from says it)
          title={'folder' in naming ? t('Edit folder') : naming.sub && naming.parentId ? t('New folder in {name}', { name: placeLabel(folderOf(naming.parentId)) }) : t('New folder')}
          confirmLabel={'folder' in naming ? t('Save') : t('Create')}
          name={'folder' in naming ? naming.folder.name : ''}
          emoji={'folder' in naming ? folderEmoji(naming.folder) : FOLDER_EMOJI}
          suggestions={folderSuggestions()}
          onSave={(name, emoji, learning) => {
            if ('folder' in naming) void editFolder(naming.folder.id, name, emoji, learning)
            else {
              const { parentId, channel: inChannel, videos, playlistId } = naming
              void createFolder(name, parentId, inChannel, emoji, learning).then((id) => {
                if (videos) for (const video of videos) void moveToFolder(video, id)
                else if (playlistId) void changePlaylist(playlistId, { folderId: id })
              })
              // Unfolded to show it, in the list and in the column
              const openId = naming.openId ?? parentId
              if (openId) openRow(openId)
              if (parentId) setClosedFolders((now) => now.filter((id) => id !== parentId))
            }
          }}
          onClose={() => setNaming(null)}
        />
      )}
      {deleting && (
        <Dialog
          request={{
            title: t('Delete {name}?', { name: deleting.name }),
            // Music's folders: back in Music's list; any other's videos: in To sort, playlists under Playlists
            message: inMusic(allFolders).has(deleting.id)
              ? foldersIn(deleting.id).length
                ? t('Its sub-folders go too. All their videos go back to the main list.')
                : t('Its videos go back to the main list.')
              : foldersIn(deleting.id).length
                ? allPlaylistsIn(deleting).length
                  ? t('Its folders inside go too. Their videos go back to To sort, their playlists to Playlists.')
                  : t('Its folders inside go too. Their videos go back to To sort.')
                : playlistsIn(deleting.id).length
                  ? t('Its videos go back to To sort, its playlists to Playlists.')
                  : t('Its videos go back to To sort.'),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => void deleteFolder(deleting.id),
          }}
          onClose={() => setDeleting(null)}
        />
      )}
      {deletingPicks && (
        <Dialog
          request={{
            title: plural(deletingPicks.videos.length, 'Delete {n} video?', 'Delete {n} videos?'),
            message:
              plural(deletingPicks.videos.length, 'It’s gone on every device.', 'They’re gone on every device.') +
              (deletingPicks.skipped ? ' ' + t('Playlist videos stay in their playlist.') : ''),
            confirmLabel: t('Delete'),
            danger: true,
            onConfirm: () => {
              void clearWatched(pickedIds(deletingPicks.videos))
              dropPicks()
            },
          }}
          onClose={() => setDeletingPicks(null)}
        />
      )}
      {markingAll && videos && (
        <Dialog
          request={{
            title: t('Mark all as watched?'),
            message: plural(videos.length, '{n} video moves to Watched.', '{n} videos move to Watched.'),
            confirmLabel: t('Mark as watched'),
            onConfirm: () => void markAllWatched(videos.map((video) => video.id)),
          }}
          onClose={() => setMarkingAll(false)}
        />
      )}
      {clearingAll && videos && (
        <Dialog
          request={{
            title: t('Clear watched videos?'),
            message: plural(videos.length, '{n} video leaves Watched for good.', '{n} videos leave Watched for good.'),
            confirmLabel: t('Clear'),
            danger: true,
            onConfirm: () => void clearWatched(videos.map((video) => video.id)),
          }}
          onClose={() => setClearingAll(false)}
        />
      )}
      {undo && (
        <div className="video-undo-spot">
          <UndoMessage className="video-undo" label={undo.label} onUndo={undo.restore} onClose={undo.skipped && (() => setUndo(null))}>
            {undo.skipped && <SkippedList skipped={undo.skipped} />}
          </UndoMessage>
        </div>
      )}
    </main>
  )
}

export default VideoView
