import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ICON_SIZES } from './appIcons'
import { AppIcon } from './AppRuleLine'
import CloseButton from './CloseButton'
import { gameName } from './coach'
import type { CoachGame } from './coachGames'
import { clockTime, dayLabel } from './dates'
import ErrorBox, { ErrorLine } from './ErrorBox'
import { HELD, playedText, readSessionLine, readSessions, type Held, type Session, type SessionLine } from './gameSessions'
import { percentText, plural, t } from './i18n'
import SessionGraph, { heldName } from './SessionGraph'
import { SettingRow } from './SettingsCard'
import Spinner from './Spinner'
import Window from './Window'

// Your sessions of a game (PC; user, 2026-12-29, mockup .claude/mockups/your-sessions.html, 1C 2A 3A), from
// the recordings (gameSessions.ts): a row under the game in Settings → Performance overlay → Your games,
// which opens a window: the session picked drawn at the top (SessionGraph.tsx), all of them under it.

export default function GameSessions({ game, color }: { game: CoachGame; color: string }) {
  const [sessions, setSessions] = useState<Session[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  // Read again when the window opens: the game may be running, or its recordings were deleted
  useEffect(() => {
    let gone = false
    readSessions(game.exe).then(
      (read) => {
        if (gone) return
        setSessions(read)
        setFailed(false)
      },
      (error) => {
        console.error('Sessions of a game:', error)
        if (!gone) setFailed(true)
      },
    )
    return () => {
      gone = true
    }
  }, [game.exe, open])

  const some = !!sessions?.length
  return (
    <>
      <SettingRow
        sub
        off={!some}
        label={t('Sessions')}
        desc={some ? inAll(sessions) : failed ? <ErrorLine>{t('Couldn’t read them')}</ErrorLine> : sessions ? t('Nothing yet') : '…'}
        about={t('Made from the recordings (“Record performance”). Restarts less than 15 minutes apart make one session. Only the time in the game counts, not behind another window.')}
      >
        <button type="button" className="setting-button" disabled={!some} onClick={() => setOpen(true)}>
          {t('Show')}
        </button>
      </SettingRow>
      {/* Out of Settings' page, like the other windows over it (AddAppRow.tsx) */}
      {open && some && createPortal(<SessionsWindow game={game} color={color} sessions={sessions} onClose={() => setOpen(false)} />, document.body)}
    </>
  )
}

const inAll = (sessions: Session[]) =>
  `${plural(sessions.length, '{n} session', '{n} sessions')} · ${t('{time} in the game', { time: playedText(sessions.reduce((sum, session) => sum + session.played, 0)) })}`

// "Today, 02:06", "14 Oct 2026, 21:30"
const startText = ({ start }: Session) => `${dayLabel(start)}, ${clockTime(start)}`
const startsText = (session: Session) => (session.files.length > 1 ? [plural(session.files.length, '{n} start', '{n} starts')] : [])

function SessionsWindow({ game, color, sessions, onClose }: { game: CoachGame; color: string; sessions: Session[]; onClose: () => void }) {
  const [start, setStart] = useState(sessions[0].start)
  const picked = sessions.find((session) => session.start === start) ?? sessions[0]
  const drawn = useLine(picked)
  const name = gameName(game)
  return (
    <Window className="dialog game-sessions" label={t('Sessions of {name}', { name })} onClose={onClose}>
      <div className="dialog-head" style={{ '--app-color': color } as React.CSSProperties}>
        <AppIcon app={{ name, icons: game.icons ?? {} }} size={ICON_SIZES.list} letter />
        <h2 title={name}>{name}</h2>
        <span className="game-sessions-all">{inAll(sessions)}</span>
        <CloseButton onClick={onClose} />
      </div>
      <div className="game-sessions-drawn">
        <p>
          {startText(picked)}
          <span className="game-sessions-length">{[playedText(picked.played), ...startsText(picked)].join(' · ')}</span>
        </p>
        {drawn === 'failed' ? (
          <div className="game-sessions-wait">
            <ErrorBox title={t('Couldn’t read this session')} detail={t('Its recording may have been deleted.')} />
          </div>
        ) : drawn ? (
          <SessionGraph session={drawn.session} line={drawn.line} />
        ) : (
          <div className="game-sessions-wait">
            <Spinner />
          </div>
        )}
      </div>
      <div className="game-sessions-list">
        {sessions.map((session) => (
          <SessionRow key={session.start} session={session} picked={session === picked} onPick={() => setStart(session.start)} />
        ))}
      </div>
    </Window>
  )
}

// The line of a session. While another one is read, the one before stays: nothing moves.
function useLine(session: Session) {
  const [drawn, setDrawn] = useState<{ session: Session; line: SessionLine } | 'failed' | null>(null)
  const read = useRef(new Map<Session, SessionLine>()) // looked at already
  useEffect(() => {
    let gone = false
    const known = read.current.get(session)
    if (known) {
      setDrawn({ session, line: known })
      return
    }
    readSessionLine(session).then(
      (line) => {
        if (line.points.length) read.current.set(session, line)
        if (!gone) setDrawn(line.points.length ? { session, line } : 'failed')
      },
      (error) => {
        console.error('A session’s line:', error)
        if (!gone) setDrawn('failed')
      },
    )
    return () => {
      gone = true
    }
  }, [session])
  return drawn
}

function SessionRow({ session, picked, onPick }: { session: Session; picked: boolean; onPick: () => void }) {
  const { shown, real, held, stutters, marks } = session
  const part = (by: Held) => Math.round(held[by])
  const [most, ...others] = HELD.filter(part).sort((a, b) => held[b] - held[a])
  return (
    <button type="button" className={`game-session${picked ? ' on' : ''}`} aria-pressed={picked} onClick={onPick}>
      <span>
        {startText(session)}
        <small>
          {[playedText(session.played), ...startsText(session)].join(' · ')}
          {stutters > 0 && <> · <span className="stutters">{plural(stutters, '{n} stutter', '{n} stutters')}</span></>}
          {marks > 0 && <> · <span className="marks">{plural(marks, '{n} mark', '{n} marks')}</span></>}
        </small>
      </span>
      <span>
        {t('{n} FPS', { n: Math.round(shown) })}
        {real !== null && <small>{t('{n} real', { n: Math.round(real) })}</small>}
      </span>
      <span>
        {most ? `${heldName(most)} ${percentText(part(most))}` : '–'}
        <small>{others.map((by) => `${by === 'fps' ? t('Limit') : heldName(by)} ${percentText(part(by))}`).join(' · ')}</small>
      </span>
    </button>
  )
}
