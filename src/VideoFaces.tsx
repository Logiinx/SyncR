import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { decimal, t } from './i18n'
import { firstLetter } from './MailCards'
import { VideoChip } from './VideoChips'

export interface Face {
  key: string // channelKey
  name: string
  icon: string | null
  count: number
  title: string
  isNew: boolean // a blue dot on its picture
}

// index.css .video-faces, in px
const FACE = 34
const GAP = 2
const AT_LEAST = 4 // pictures: less room than that beside the folders, they get a line of their own

// The channels of what the list shows, as pictures beside the folder buttons (user, 2026-12-27, mockup
// video-channel-filter.html 2A): a click shows only that one's videos, another click all of them again.
// As many as fit, the picked one always; the magnifier lists them all (VideoPickList).
export function VideoFaces({ channels, picked, finding, onPick, onMenu, onFind }: {
  channels: Face[]
  picked: string // '': none
  finding: boolean // the magnifier's list is open
  onPick: (key: string) => void
  onMenu: (key: string, x: number, y: number) => void
  onFind: (under: DOMRect) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState(0)
  const measure = useRef(() => {
    if (!box.current) return
    const named = box.current.querySelector<HTMLElement>('.video-chip.lit')
    const room = box.current.clientWidth - FACE - (named ? named.offsetWidth + GAP : 0) // the magnifier: as wide as a picture
    setFit(Math.max(0, Math.floor(room / (FACE + GAP))) + (named ? 1 : 0))
  })
  useLayoutEffect(() => measure.current()) // its name or count can change too
  useEffect(() => {
    const watch = new ResizeObserver(() => measure.current())
    watch.observe(box.current!)
    return () => watch.disconnect()
  }, [])
  const first = channels.slice(0, fit)
  const one = channels.find((channel) => channel.key === picked)
  const shown = one && !first.includes(one) ? [...channels.slice(0, Math.max(0, fit - 1)), one] : first
  return (
    <div className="video-faces" ref={box} role="group" aria-label={t('Channels')} style={{ flexBasis: Math.min(channels.length, AT_LEAST) * (FACE + GAP) + FACE }}>
      {shown.map((channel) => {
        const lit = channel === one
        return (
          <VideoChip
            key={channel.key}
            id={`c:${channel.key}`}
            lit={lit}
            className="face"
            aria-pressed={lit}
            aria-label={channel.name}
            title={channel.title}
            onClick={() => onPick(lit ? '' : channel.key)}
            onContextMenu={(e) => {
              e.preventDefault()
              onMenu(channel.key, e.clientX, e.clientY)
            }}
          >
            <Picture key={channel.icon} src={channel.icon} name={channel.name} />
            {lit && <span className="video-chip-name">{channel.name}</span>}
            {lit && <span className="video-chip-count">{decimal(channel.count, 0)}</span>}
            {!lit && channel.isNew && <span className="video-new-mark" />}
          </VideoChip>
        )
      })}
      <VideoChip
        id="channels"
        open={finding}
        className="ghost find"
        aria-haspopup="menu"
        aria-expanded={finding}
        aria-label={t('Search channels')}
        title={t('Search channels')}
        onClick={(e) => onFind(e.currentTarget.getBoundingClientRect())}
      >
        <Search size={16} />
      </VideoChip>
    </div>
  )
}

// Without a picture (or one that doesn't load): the name's first letter, as nothing else says who it is
function Picture({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) return <span className="video-follow-icon">{firstLetter(name)}</span>
  return <img className="video-follow-icon" src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
}
