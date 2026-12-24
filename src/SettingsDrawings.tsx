import { useState, type ReactNode, type SyntheticEvent } from 'react'
import { Archive, Check, ChevronRight, Ellipsis, FolderInput, KeyRound, MailOpen, Trash2 } from 'lucide-react'
import type { MailDrag } from './desktop'
import { PlaytimeShort, SteamIcon } from './GameExtrasView'
import { useJoinTimes, usePricesRight, useShortPlaytime } from './gamesOptions'
import { plural, t } from './i18n'
import type { LinkPreviewSettings } from './linkPreviews'
import { dragActionName } from './MailDrag'
import { formatEuros } from './prices'
import { playedText, playedTime } from './steam'

// Small drawings in Settings (user, 2026-12-23, mockup settings-drawings.html, A): one at the top of
// a group whose words describe a look badly, always there, showing what's chosen now. They copy the
// real things in small: change one here when its look changes. Search shows them only with their
// whole group (SettingsSearch.tsx).

export function Drawing({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={className ? `settings-drawing ${className}` : 'settings-drawing'} aria-hidden="true">
      {children}
    </div>
  )
}

// A group's rows under its drawing, which stays in view while they scroll (user, 2026-12-24). It can
// depend on the row in use: the one last under the mouse, tapped or reached with the keyboard, among
// those with a `draws` (SettingRow); `first` before that.
export function DrawnGroup<Row extends string = never>({ first, draw, children }: { first?: Row; draw: (row: Row) => ReactNode; children: ReactNode }) {
  const [row, setRow] = useState(first as Row)
  const follow = (event: SyntheticEvent) => {
    const draws = (event.target as Element).closest<HTMLElement>('[data-draws]')?.dataset.draws
    if (draws) setRow(draws as Row)
  }
  return (
    <div className="drawn-group" onPointerOver={follow} onFocus={follow}>
      <div className="drawn-stays">{draw(row)}</div>
      {children}
    </div>
  )
}

function Pointer({ left, top }: { left: number | string; top: number }) {
  return (
    <svg className="drawn-pointer" style={{ left, top }} viewBox="0 0 14 18">
      <path d="M1 1v13l3.5-3 2.3 5.5 2.4-1L7 10h5z" />
    </svg>
  )
}

// ---------- Links → Look: two links in a note, or the card over a link (linkPreviews.ts) ----------

export type LinkRow = 'cards' | 'hover'

const SITE = 'example.com' // i18n-ok: an address
const PAGE = `${SITE}/page` // i18n-ok: an address

export function LinksDrawing({ links, row }: { links: LinkPreviewSettings; row: LinkRow }) {
  const postFirst = links.order === 'post'
  const writer = <span className="drawn-writer">{t('Who wrote it')}</span>
  const post = <span className="drawn-post">{t('What the post says')}</span>
  const words = postFirst ? <>{post}{writer}</> : <>{writer}{post}</>
  const large = (
    <>
      <span className="drawn-site"><i className="drawn-icon" />{SITE}</span>
      {words}
      <i className="drawn-photo" />
    </>
  )
  if (row === 'hover') {
    return (
      <Drawing>
        <div className="drawn-note">
          {t('Read')} <span className="drawn-link">{t('this page')}</span>
        </div>
        {links.hover !== 'off' && (
          <span className={`drawn-card drawn-over ${links.hover}${postFirst ? ' post-first' : ''}`}>
            {links.hover === 'large' ? large : words}
            <span className="drawn-link">{PAGE}</span>
          </span>
        )}
        <Pointer left={64} top={16} />
      </Drawing>
    )
  }
  const { style, groups } = links
  const chips = groups === 'chips'
  const card = (key: number) =>
    style === 'off' ? <span key={key} className="drawn-link">{PAGE}</span>
    : style === 'line' || chips ? (
      <span key={key} className="drawn-card line">
        <i className="drawn-icon" />
        {postFirst ? post : writer}
        {!chips && <span className="drawn-rest">· {postFirst ? t('Who wrote it') : t('What the post says')}</span>}
      </span>
    ) : (
      <span key={key} className={`drawn-card ${style}${postFirst ? ' post-first' : ''}`}>
        {style === 'large' ? large : <><i className="drawn-photo" /><span className="drawn-words">{words}</span></>}
      </span>
    )
  return (
    <Drawing>
      <div className="drawn-note">
        {t('Two links in a note')}
        {style !== 'off' && groups === 'folded' ? (
          <div className="drawn-folded">
            <ChevronRight size={10} /><i className="drawn-icon" /><i className="drawn-icon" />{plural(2, '{n} link', '{n} links')}
          </div>
        ) : (
          <div className={`drawn-cards${style === 'off' ? '' : ` ${groups}`}`}>{[card(1), card(2)]}</div>
        )}
      </div>
    </Drawing>
  )
}

// ---------- Games → Lists: a tile and a Playing card (GamesView.tsx) ----------

const PLAYED = 42 * 60 // minutes
const TIMES = { off: 0, main: 52, plus: 104, full: 175 } // hours

export function GamesDrawing() {
  const hours = TIMES[useShortPlaytime()]
  const joined = useJoinTimes()
  const pricesRight = usePricesRight()
  const time = hours > 0 && <PlaytimeShort seconds={hours * 3600} />
  return (
    <Drawing>
      <div className="drawn-tile">
        <i className="drawn-cover" />
        <div className="drawn-name">{t('A game')}</div>
        <div className={pricesRight ? 'drawn-tile-lines beside' : 'drawn-tile-lines'}>
          <div><span>2025</span>{time}</div>
          <div className="drawn-prices">
            <span className="price-dearer"><SteamIcon /> {formatEuros('29.99')}</span>
            <span><KeyRound className="price-icon" /> {formatEuros('18.50')}</span>
          </div>
        </div>
      </div>
      <div className="drawn-playing">
        <i className="drawn-cover" />
        <div>
          <div className="drawn-name">{t('A game')}</div>
          {time && joined ? <>{playedTime(PLAYED)} / {time}</> : <>{playedText(PLAYED)}{time && <> · {time}</>}</>}
        </div>
      </div>
    </Drawing>
  )
}

// ---------- Alerts → Emails: an email dragged far enough (MailDrag.tsx) ----------

export type MailRow = 'right' | 'left'

export function MailDragDrawing({ row, action }: { row: MailRow; action: MailDrag }) {
  const Icon = action === 'archive' ? Archive : action === 'trash' ? Trash2 : MailOpen
  return (
    <Drawing>
      <div className={`drawn-mail ${action === 'none' ? 'still' : row}`}>
        {action !== 'none' && (
          <div className={`drawn-action ${action}`}>
            <Icon size={12} />
            {dragActionName(action, true)}
          </div>
        )}
        <div className="drawn-email">
          <div className="drawn-name">{t('Someone')}</div>
          {t('An email')}
        </div>
      </div>
      <Pointer left={action === 'none' ? '50%' : row === 'left' ? '30%' : '66%'} top={68} />
    </Drawing>
  )
}

// ---------- Video: the folder button on a list's row (VideoView.tsx), the player's bar (video-bar.html) ----------

export function FolderButtonDrawing({ on }: { on: boolean }) {
  const row = (key: number, pointed: boolean) => (
    <div key={key} className={pointed ? 'drawn-video pointed' : 'drawn-video'}>
      <i className="drawn-photo" />
      <span className="drawn-name">{t('A video')}</span>
      {pointed && on && <FolderInput className="drawn-folder" size={14} />}
      {pointed && <Check size={14} />}
    </div>
  )
  return (
    <Drawing>
      <div className="drawn-videos">{[row(1, false), row(2, true), row(3, false)]}</div>
      <Pointer left="42%" top={62} />
    </Drawing>
  )
}

export function PlayerBarDrawing({ dim, black, watchedSide }: { dim: boolean; black: boolean; watchedSide: 'left' | 'right' }) {
  const watched = <Check size={12} />
  return (
    <Drawing>
      <div className="drawn-player">
        <div className={`drawn-bar${black ? ' black' : ''}${dim ? ' dim' : ''}`}>
          <Ellipsis size={12} />
          {watchedSide === 'left' && watched}
          <span className="drawn-name">{t('A video')}</span>
          {watchedSide === 'right' && watched}
        </div>
        <i className="drawn-photo" />
      </div>
    </Drawing>
  )
}
