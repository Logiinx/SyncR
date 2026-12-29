import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clockTime, lengthText } from './dates'
import { HELD, thinned, type Held, type LinePoint, type Session, type SessionLine } from './gameSessions'
import { percentText, plural, t } from './i18n'

// A session of a game as a line (GameSessionsWindow.tsx; mockup .claude/mockups/your-sessions.html, 2A 3A): all and
// real frames per second, a strip under them for what held the game back, a tick per stutter, your marks. Only
// the time played, a dotted line at each break. The words under it: the whole session, or the moment under
// the mouse.

const LEFT = 30 // for the numbers of the lines
const HEIGHT = 130
const PAD = 6 // above the top line and below the bottom one
const STRIP = 14 // the strip's own room, under the lines
const FOOT = HEIGHT + STRIP
const POINT = 1.5 // px: a point is at least this wide
const TIME_ROOM = 62 // px between two times under the graph
const CLOCK_ROOM = 48 // px: a mark with its clock
const EVERY = [1, 2, 5, 10, 15, 20, 30, 60, 120, 240, 480] // minutes

export const heldName = (held: Held) => ({ gpu: 'GPU', cpu: 'CPU', fps: t('Frame limit') })[held] // i18n-ok (as on the overlay)

export default function SessionGraph({ session, line }: { session: Session; line: SessionLine }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [at, setAt] = useState<number | null>(null) // s played, under the mouse
  // In CSS pixels, so lines and text stay sharp; before the first frame
  useLayoutEffect(() => {
    const element = box.current!
    setWidth(element.clientWidth)
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const room = Math.max(1, width - LEFT)
  const points = useMemo(() => thinned(line.points, Math.floor(room / POINT)), [line, room])
  const pointed = at === null ? undefined : points.findLast((point) => point.x <= at)
  const x = (played: number) => LEFT + (played / line.played) * room
  const middle = (point: LinePoint) => x(point.x + point.lasts / 2)

  return (
    <>
      <div
        ref={box}
        className="session-graph"
        onMouseMove={(e) => {
          // A share of the box: the same under the app's zoom
          const rect = e.currentTarget.getBoundingClientRect()
          const place = ((e.clientX - rect.left) / rect.width) * width - LEFT
          setAt(place < 0 ? null : Math.min(line.played, (place / room) * line.played))
        }}
        onMouseLeave={() => setAt(null)}
      >
        {width > 0 && (
          <svg width={width} height={FOOT + 18} viewBox={`0 0 ${width} ${FOOT + 18}`} role="img" aria-label={t('Frames per second')}>
            <Drawn points={points} line={line} real={session.real !== null} width={width} x={x} middle={middle} />
            {pointed && <line className="now" x1={middle(pointed)} x2={middle(pointed)} y1={PAD} y2={FOOT - 4} />}
          </svg>
        )}
      </div>
      {/* Both in one place, so the window never changes height under the mouse */}
      <div className="session-words">
        <Whole session={session} hidden={!!pointed} />
        {pointed && <Moment point={pointed} line={line} real={session.real !== null} />}
      </div>
    </>
  )
}

function Drawn({ points, line, real, width, x, middle }: {
  points: LinePoint[]
  line: SessionLine
  real: boolean
  width: number
  x: (played: number) => number
  middle: (point: LinePoint) => number
}) {
  // 4 lines at most above 0, at round numbers of frames per second
  const highest = Math.max(1, ...points.map((point) => point.shown))
  let step = 15
  while (highest / step > 4) step *= 2
  const top = Math.ceil(highest / step) * step
  const y = (frames: number) => PAD + (1 - frames / top) * (HEIGHT - 2 * PAD)
  const levels = Array.from({ length: top / step + 1 }, (_, i) => i * step)

  const path = (key: 'shown' | 'real') =>
    points
      .map((point, i) => {
        const frames = point[key]
        if (frames === null) return ''
        const goesOn = i > 0 && !point.afterBreak && points[i - 1][key] !== null
        return `${goesOn ? 'L' : 'M'}${middle(point).toFixed(1)} ${y(frames).toFixed(1)}${goesOn ? '' : 'h0'}` // h0: a point alone is a dot
      })
      .join('')

  // Neighbours held back by the same thing: one box
  const strip: { held: Held | null; from: number; to: number }[] = []
  for (const { held, x: from, lasts } of points) {
    const last = strip.at(-1)
    if (last?.held === held) last.to = from + lasts
    else strip.push({ held, from, to: from + lasts })
  }

  const minutes = line.played / 60
  const every = EVERY.find((every) => minutes / every <= (width - LEFT) / TIME_ROOM) ?? EVERY.at(-1)!
  const times = Array.from({ length: Math.floor(minutes / every) }, (_, i) => (i + 1) * every).filter((time) => x(time * 60) <= width - 16)

  // A mark's clock is after its flag, or before it at the right edge; none when the next mark is in the way
  const marks = line.marks.map((mark, i) => {
    const place = x(mark.x)
    const before = place + CLOCK_ROOM > width
    const [last, next] = [line.marks[i - 1], line.marks[i + 1]]
    const free = before ? !last || place - x(last.x) >= 2 * CLOCK_ROOM : !next || x(next.x) - place >= CLOCK_ROOM
    return { place, before, clock: free ? mark.clock : '' }
  })

  return (
    <>
      {levels.map((level) => (
        <g key={level}>
          <line className="grid" x1={LEFT} x2={width} y1={y(level)} y2={y(level)} />
          <text x={LEFT - 6} y={y(level) + 4} textAnchor="end">{level}</text>
        </g>
      ))}
      {line.breaks.map((played) => (
        <line key={played} className="break" x1={x(played)} x2={x(played)} y1={PAD} y2={FOOT - 2} />
      ))}
      {line.stutters.map((played, i) => (
        <line key={i} className="stutter" x1={x(played)} x2={x(played)} y1={HEIGHT - PAD - 12} y2={HEIGHT - PAD} />
      ))}
      <path className="all" d={path('shown')} />
      {real && <path className="real" d={path('real')} />}
      {strip.map(({ held, from, to }) => (
        <rect key={from} className={`held ${held ?? ''}`} x={x(from)} y={HEIGHT + 4} width={x(to) - x(from)} height={6} />
      ))}
      {times.map((time) => (
        <text key={time} x={x(time * 60)} y={FOOT + 14} textAnchor="middle">{lengthText(time)}</text>
      ))}
      {marks.map(({ place, before, clock }, i) => (
        <g key={i} className="mark">
          <line x1={place} x2={place} y1={PAD} y2={FOOT - 4} />
          <path d={before ? `M${place} ${PAD - 5}h-9l2.5 3.5-2.5 3.5h9z` : `M${place} ${PAD - 5}h9l-2.5 3.5 2.5 3.5h-9z`} />
          {clock && <text x={place + (before ? -13 : 13)} y={PAD + 2} textAnchor={before ? 'end' : 'start'}>{clock}</text>}
        </g>
      ))}
    </>
  )
}

// The whole session, which also says what each color is
function Whole({ session, hidden }: { session: Session; hidden: boolean }) {
  const { shown, real, held, stutters } = session
  return (
    <p className={hidden ? 'hidden' : undefined}>
      <span><i className="all" />{t('All|frames')} <b>{Math.round(shown)}</b></span>
      {real !== null && <span><i className="real" />{t('Real|frames')} <b>{Math.round(real)}</b></span>}
      {HELD.filter((by) => Math.round(held[by])).map((by) => (
        <span key={by}><i className={`held ${by}`} />{heldName(by)} <b>{percentText(Math.round(held[by]))}</b></span>
      ))}
      {stutters > 0 && <span><i className="stutter" />{t('Stutters')} <b>{stutters}</b></span>}
    </p>
  )
}

function Moment({ point, line, real }: { point: LinePoint; line: SessionLine; real: boolean }) {
  const inIt = (played: number) => played >= point.x && played < point.x + point.lasts
  const stutters = line.stutters.filter(inIt).length
  const marks = line.marks.filter((mark) => inIt(mark.x))
  return (
    <p>
      <span><b>{clockTime(point.at)}</b></span>
      <span><i className="all" />{t('All|frames')} <b>{Math.round(point.shown)}</b></span>
      {real && <span><i className="real" />{t('Real|frames')} <b>{point.real === null ? '–' : Math.round(point.real)}</b></span>}
      {point.held && <span><i className={`held ${point.held}`} />{heldName(point.held)}</span>}
      {stutters > 0 && <span className="stutters">{plural(stutters, '{n} stutter', '{n} stutters')}</span>}
      {marks.length > 0 && <span className="marks">{plural(marks.length, '{n} mark', '{n} marks')}</span>}
    </p>
  )
}
