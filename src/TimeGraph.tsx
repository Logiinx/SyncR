import type { ReactNode } from 'react'
import { clockTime } from './dates'
import { t } from './i18n'

// What the Hardware graph (HardwareGraph.tsx) and the mouse battery's (MouseBatteryPopup.tsx) share:
// the size, the horizontal lines with their numbers, the hours under them, the line at midnight and
// the mouse. Each draws its own lines inside. Mockup: .claude/mockups/mouse-battery-graph.html, B and H2;
// the battery's since: mouse-battery-graph-2.html.

export const GRAPH_W = 306 // as wide as the pop-ups' inside
export const GRAPH_H = 120
export const GRAPH_PAD = 6 // above the top line and below the bottom one
const NUMBER_ROOM = 13 // from one line's number to the next, at least
const TODAY_ROOM = 66 // "Today" by the midnight line, "Aujourd’hui" in French

export interface Levels {
  low: number
  high: number
  step: number
}

// Where a value is, from the top
export const levelY = ({ low, high }: Levels, n: number) => GRAPH_PAD + (1 - (n - low) / (high - low)) * (GRAPH_H - 2 * GRAPH_PAD)

interface Props {
  left: number // room for the numbers of the lines
  levels: Levels
  levelText: (level: number) => string
  over?: number // a level with a number of its own, drawn inside: the ones too close give way
  onPoint: (place: number | null) => void // the mouse: 0 at the graph's left, 1 at its right; null: gone
  onPress?: (place: number) => void // a click there
  marks?: number // room for marks between the graph and its times
  children: ReactNode
}

export function TimeGraph({ left, levels, levelText, over, onPoint, onPress, marks = 0, children }: Props) {
  const lines = Array.from({ length: Math.round((levels.high - levels.low) / levels.step) + 1 }, (_, i) => levels.low + i * levels.step)
  const height = GRAPH_H + marks + 18 // with the times

  function placeOf(e: React.MouseEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * GRAPH_W
    return Math.max(0, Math.min(1, (x - left) / (GRAPH_W - left)))
  }

  return (
    <svg
      className="time-graph"
      width={GRAPH_W}
      height={height}
      viewBox={`0 0 ${GRAPH_W} ${height}`}
      onMouseMove={(e) => onPoint(placeOf(e))}
      onMouseLeave={() => onPoint(null)}
      onClick={onPress && ((e) => onPress(placeOf(e)))}
    >
      {/* The whole of it follows the mouse, not only the lines */}
      <rect width={GRAPH_W} height={height} fill="transparent" />
      {lines.map((level) => (
        <g key={level}>
          <line className="grid" x1={left} x2={GRAPH_W} y1={levelY(levels, level)} y2={levelY(levels, level)} />
          {(over === undefined || Math.abs(levelY(levels, level) - levelY(levels, over)) >= NUMBER_ROOM) && (
            <text x={left - 6} y={levelY(levels, level) + 4} textAnchor="end">
              {levelText(level)}
            </text>
          )}
        </g>
      ))}
      {children}
    </svg>
  )
}

// A word under the graph, left out too close to an edge. lit: brighter (today)
export function TimeLabel({ x, left, marks = 0, lit, children }: { x: number; left: number; marks?: number; lit?: boolean; children: string }) {
  if (x < left + 10 || x > GRAPH_W - 14) return null
  return (
    <text className={lit ? 'lit' : undefined} x={x} y={GRAPH_H + marks + 14} textAnchor="middle">
      {children}
    </text>
  )
}

// Under a graph of the last 24 hours: round times of the clock, every 4 hours (or `every` minutes),
// and a line where today begins
export function DayTimes({ from, to, left, every = 4 * 60, marks }: { from: number; to: number; left: number; every?: number; marks?: number }) {
  const xOf = (at: number) => left + ((at - from) / (to - from)) * (GRAPH_W - left)
  const times: number[] = []
  const time = new Date(from)
  time.setHours(0, Math.floor((time.getHours() * 60 + time.getMinutes()) / every) * every, 0, 0)
  for (; time.getTime() <= to; time.setMinutes(time.getMinutes() + every)) times.push(time.getTime())
  const midnight = new Date(to).setHours(0, 0, 0, 0)
  const x = xOf(midnight)
  return (
    <>
      {times.map((at) => (
        <TimeLabel key={at} x={xOf(at)} left={left} marks={marks}>
          {clockTime(at)}
        </TimeLabel>
      ))}
      {midnight > from && (
        <>
          <line className="midnight" x1={x} x2={x} y1={GRAPH_PAD} y2={GRAPH_H - GRAPH_PAD} />
          {x + TODAY_ROOM <= GRAPH_W && (
            <text x={x + 5} y={GRAPH_PAD + 12}>
              {t('Today')}
            </text>
          )}
        </>
      )}
    </>
  )
}
