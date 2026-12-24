import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Mouse, Settings, Zap } from 'lucide-react'
import { decimal, lowerFirst, percentText, t } from './i18n'
import { ageText, clockTime, dayMonth, nearDay, weekdayDay } from './dates'
import { read, write } from './localState'
import StripPopup, { type Anchor } from './StripPopup'
import { FillSwitch } from './tabLines'
import { DayTimes, GRAPH_H, GRAPH_PAD, GRAPH_W, levelY, TimeGraph, TimeLabel } from './TimeGraph'
import { lowNow, readingTime, savedLow, timeLeftText, type MouseBatteryStatus } from './mouseBattery'
import {
  chargingSince,
  correctedNow,
  drainedFast,
  fullAt,
  graphParts,
  HISTORY_KEY,
  jump,
  lastCharged,
  loadHistory,
  perDay,
  percentScale,
  shownReadings,
  timeLeft,
  type History,
  type Reading,
  type TimeLeft,
} from './mouseBatteryHistory'

// The mouse battery strip's pop-up (PC; mockups in .claude/mockups: mouse-battery-flyout.html, part 3;
// the graph: mouse-battery-graph.html, B; when it gets low: mouse-battery-time-left.html, A): opened by a left click on the strip, in the widget menu's window (widgetMenu.tsx, widget_menu.rs),
// just above the strip (StripPopup). Name and ⚙ (Settings → Mouse battery), the percent
// and its bar, when it gets low, then a remembered switch: the last 7 days with a guess ahead,
// the last 24 h, or one row per charge. The mouse over a graph: the percent and its bar are those of
// that moment. The history comes from localStorage (the main window writes it).

type View = 'week' | 'day' | 'charges'
const VIEW_KEY = 'syncr.mouseBattery.view' // this PC only
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const MINUTE = 60 * 1000
const LEFT = 38 // the graph's room for "100 %"
const GUESS_ROOM = 0.4 * DAY // after the end of the guess
const DAY_ROOM = 50 // from one day's name to the next, at least
const ROWS = 6 // charges shown

interface Props {
  anchor: Anchor | null // the strip, screen pixels from the window's corner (null: by the mouse)
  x: number // the mouse, CSS pixels
  y: number
  onSettings: () => void
  onClose: () => void
}

export default function MouseBatteryPopup({ anchor, x, y, onSettings, onClose }: Props) {
  const [history, setHistory] = useState(loadHistory)
  const [status, setStatus] = useState<MouseBatteryStatus | null>(null)
  const [view, setView] = useState<View>(() => read<View>(VIEW_KEY, 'week'))
  const [hover, setHover] = useState<number | null>(null) // the time of the reading under the mouse
  const low = useRef(savedLow()).current

  // The latest check (asleep or not), now and every 30 s; the history as the main window adds to it
  useEffect(() => {
    let gone = false
    const ask = () => invoke<MouseBatteryStatus>('mouse_battery_status').then((now) => !gone && setStatus(now), console.error)
    void ask()
    const timer = setInterval(ask, 30_000)
    const onStorage = (e: StorageEvent) => {
      if (e.key !== HISTORY_KEY) return
      setHistory(loadHistory())
      void ask()
    }
    addEventListener('storage', onStorage)
    return () => {
      gone = true
      clearInterval(timer)
      removeEventListener('storage', onStorage)
    }
  }, [])

  function choose(next: View) {
    setView(next)
    setHover(null)
    write(VIEW_KEY, next)
  }

  // The mouse's own reading first (it also knows charging and asleep), else the history's last
  const saved = history.readings[history.readings.length - 1]
  const last = status?.last ?? (saved ? { percent: saved.percent, charging: saved.charging, millivolts: saved.mv, at: saved.at } : null)
  const asleep = status ? !status.answering && !!last : false
  const charging = !!last?.charging && !asleep
  const corrected = last ? correctedNow(history, { percent: last.percent, charging }) : null
  const shown = corrected ?? last?.percent ?? 0
  const isLow = !!last && !charging && shown <= low
  const left = charging ? null : timeLeft(history, low)
  const since = charging ? chargingSince(history) : null
  const charged = lastCharged(history)
  const full = charging && last ? fullAt(history, last) : null
  const shownHistory = useMemo(() => shownReadings(history), [history])

  // The reading under the mouse, as the graph draws it and as the mouse said it (same order)
  const index = hover === null ? -1 : history.readings.findIndex((r) => r.at === hover)
  const pointed = index < 0 ? null : { ...shownHistory[index], percent: Math.round(shownHistory[index].percent) }
  const said = index < 0 ? null : history.readings[index]
  const percent = pointed?.percent ?? shown
  const red = pointed ? !pointed.charging && pointed.percent <= low : isLow

  const lines: { text: string; dim?: boolean }[] = []
  if (!last) lines.push({ text: t('No answer yet'), dim: true })
  else if (charging) {
    if (since) lines.push({ text: t('Charging since {time}', { time: clockTime(since) }) })
    if (full != null) lines.push({ text: full > Date.now() ? t('Full around {time}', { time: clockTime(full) }) : t('Probably full') })
    if (corrected != null && last.percent > corrected)
      lines.push({ text: t('Reads about {percent} high while plugged in', { percent: percentText(last.percent - corrected) }), dim: true })
  } else if (isLow) lines.push({ text: lowNow() })
  else if (left) lines.push({ text: timeLeftText(left) })
  else if (!asleep) lines.push({ text: t('Time left: known after a few hours of use'), dim: true })
  // The hour after unplugging: still sliding down from the charger's push
  if (last && !charging && corrected != null)
    lines.push({ text: t('Reads about {percent} high until it settles', { percent: percentText(last.percent - corrected) }), dim: true })
  if (last && !charging && charged) lines.push({ text: t('Last charged {when}', { when: lowerFirst(ageText(charged) ?? '') }), dim: true })
  if (last) lines.push({ text: t('Last reading {time} · {volts} V', { time: readingTime(last.at), volts: decimal(last.millivolts / 1000, 2) }), dim: true })

  const title = view === 'day' ? t('Last 24 h') : view === 'charges' ? t('Last charges') : left?.path.length ? t('Last 7 days and guess') : t('Last 7 days')

  return (
    <StripPopup anchor={anchor} x={x} y={y} className={['battery-popup', red && 'low', asleep && !pointed && 'asleep'].filter(Boolean).join(' ')} onClose={onClose}>
      <div className="strip-popup-head">
        <Mouse size={16} />
        <span>{t('Teevolution Terra Pro')}</span>
        <button className="icon-button" title={t('Mouse battery settings')} onClick={onSettings}>
          <Settings size={15} />
        </button>
      </div>
      <div className="battery-popup-big">
        {pointed && said ? (
          <>
            <span className="battery-popup-percent">{`${pointed.percent !== said.percent ? '~' : ''}${percentText(pointed.percent)}`}</span>
            <span className="battery-popup-pointed">
              {pointed.percent !== said.percent && <div>{t('(reads {percent})', { percent: percentText(said.percent) })}</div>}
              <div>{pointedText(said)}</div>
            </span>
          </>
        ) : (
          <>
            <span className="battery-popup-percent">{last ? `${corrected != null ? '~' : ''}${percentText(shown)}` : '–'}</span>
            {corrected != null && last && <span className="battery-popup-reads">{t('(reads {percent})', { percent: percentText(last.percent) })}</span>}
            {/* The word is in the line below ("Charging since…"): here only the bolt, so "(reads …)" fits */}
            {charging && (
              <span className="battery-popup-state charging" title={t('Charging')}>
                <Zap size={18} />
              </span>
            )}
            {asleep && <span className="battery-popup-state">{t('Asleep or out of reach')}</span>}
          </>
        )}
      </div>
      <div className="battery-popup-bar">
        <i style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
      </div>
      <div className="battery-popup-lines">
        {lines.map((line, index) => (
          <div key={index} className={line.dim ? 'dim' : undefined}>
            {line.text}
          </div>
        ))}
      </div>
      <div className="strip-popup-view">
        <span title={title}>{title}</span>
        <FillSwitch
          className="strip-popup-switch"
          label={t('Shown')}
          value={view}
          onChange={choose}
          options={[
            { value: 'week', label: t('7 days') },
            { value: 'day', label: t('24 h') },
            { value: 'charges', label: t('Charges') },
          ]}
        />
      </div>
      {view === 'charges' ? (
        <Charges history={history} />
      ) : view === 'day' && last && last.at < Date.now() - DAY ? (
        <div className="strip-popup-empty">{t('Nothing recorded in the last 24 h')}</div>
      ) : (
        <Graph readings={shownHistory} week={view === 'week'} left={left} low={low} pointed={pointed} onPoint={setHover} />
      )}
    </StripPopup>
  )
}

// "6%", under 1 % a day "0.5%"
const rateText = (rate: number) => (rate < 1 ? percentText(decimal(rate, 1)) : percentText(Math.round(rate)))

// The percent over time, in the frame shared with the Hardware graph: a line (thinner where nothing
// was read), the charging times as a bar with a bolt at the bottom, your low level in red, a dot on
// the latest reading or the one under the mouse. The 7 days always show 0 to 100 %, and a dashed
// guess down to that level, up to 7 days ahead, on the same time scale; the 24 h zoom in on the day's percents. The line
// is corrected for the charger (shownReadings).
function Graph({ readings, week, left, low, pointed, onPoint }: { readings: Reading[]; week: boolean; left: TimeLeft | null; low: number; pointed: Reading | null; onPoint: (at: number | null) => void }) {
  const now = Date.now()
  const from = now - (week ? 7 * DAY : DAY)
  const last = readings[readings.length - 1] as Reading | undefined
  // The guess: from the latest reading down to the low level (a little room after it), or as far as
  // the graph goes
  const guess: [number, number][] = week && last && left?.path.length ? [[last.at, last.percent], ...left.path] : []
  const to = guess.length ? Math.min(left!.at + GUESS_ROOM, now + 7 * DAY) : now
  const { stretches, charging } = useMemo(() => graphParts(readings, from, now), [readings, Math.floor(from / MINUTE)])
  const line = stretches.flat()
  const levels = week ? { low: 0, high: 100, step: 25 } : percentScale(line.map((r) => r.percent))
  const xOf = (at: number) => LEFT + ((at - from) / (to - from)) * (GRAPH_W - LEFT)
  const yOf = (percent: number) => levelY(levels, Math.max(0, Math.min(100, percent)))
  const points = (list: Reading[]) => list.map((r) => `${xOf(r.at).toFixed(1)},${yOf(r.percent).toFixed(1)}`).join(' ')
  const bottom = GRAPH_H - GRAPH_PAD
  const dot = pointed ?? (last && last.at >= from ? last : null)

  // The reading nearest the mouse (none on the guess, or far from any in a hole)
  function onMove(place: number | null) {
    if (place === null) return onPoint(null)
    const at = from + place * (to - from)
    let best: Reading | null = null
    for (const r of readings) if (r.at >= from && (!best || Math.abs(r.at - at) < Math.abs(best.at - at))) best = r
    onPoint(best && Math.abs(xOf(best.at) - xOf(at)) <= 12 ? best.at : null)
  }

  return (
    <TimeGraph left={LEFT} levels={levels} levelText={(level) => percentText(level)} onPoint={onMove}>
      {week ? <WeekTimes from={from} to={to} /> : <DayTimes from={from} to={to} left={LEFT} />}
      {low >= levels.low && low <= levels.high && <line className="low" x1={LEFT} x2={GRAPH_W} y1={yOf(low)} y2={yOf(low)} />}
      {charging.map(([start, end]) => {
        const width = Math.max(4, xOf(end) - xOf(start))
        const x = Math.min(xOf(start), GRAPH_W - width)
        return (
          <g key={start}>
            <rect className="charging" x={x} y={bottom - 4} width={width} height={4} rx={1} />
            <Zap className="charging" size={11} strokeWidth={0} x={Math.max(LEFT, Math.min(GRAPH_W - 11, x + width / 2 - 5.5))} y={bottom - 17} />
          </g>
        )
      })}
      <polyline className="gap" points={points(line)} />
      {stretches.map((list) => (
        <polyline key={list[0].at} className="line" points={points(list)} />
      ))}
      {guess.length > 0 && <polyline className="guess" points={cutAt(guess, to).map(([at, percent]) => `${xOf(at).toFixed(1)},${yOf(percent).toFixed(1)}`).join(' ')} />}
      {pointed && <line className="hover" x1={xOf(pointed.at)} x2={xOf(pointed.at)} y1={2} y2={GRAPH_H - 2} />}
      {dot && <circle className="dot" cx={xOf(dot.at)} cy={yOf(dot.percent)} r={4} />}
    </TimeGraph>
  )
}

// The guess as far as the graph goes: the part of the line after that time cut off
function cutAt(line: [number, number][], to: number): [number, number][] {
  const next = line.findIndex(([at]) => at > to)
  if (next < 1) return line
  const [[a, from], [b, end]] = [line[next - 1], line[next]]
  return [...line.slice(0, next), [to, from + ((end - from) * (to - a)) / (b - a)]]
}

// Under the 7 days: a line at each midnight, the names in the middle of their day, as many as fit
function WeekTimes({ from, to }: { from: number; to: number }) {
  const xOf = (at: number) => LEFT + ((at - from) / (to - from)) * (GRAPH_W - LEFT)
  const every = Math.ceil(DAY_ROOM / (xOf(from + DAY) - LEFT))
  const midnights: number[] = []
  const day = new Date(from)
  day.setHours(24, 0, 0, 0)
  for (; day.getTime() <= to; day.setDate(day.getDate() + 1)) midnights.push(day.getTime())
  return midnights.map((at, index) => (
    <g key={at}>
      <line className="grid" x1={xOf(at)} x2={xOf(at)} y1={GRAPH_PAD} y2={GRAPH_H - GRAPH_PAD} />
      {index % every === 0 && (
        <TimeLabel x={xOf(at + DAY / 2)} left={LEFT}>
          {weekdayDay(at)}
        </TimeLabel>
      )}
    </g>
  ))
}

// Right of the percent, for the reading under the mouse: "Yesterday, 14:32 · 3.80 V"
function pointedText({ at, mv }: Reading) {
  const near = nearDay(at)
  const time = near === t('Today') ? clockTime(at) : `${near ?? weekdayDay(at)}, ${clockTime(at)}`
  return mv > 0 ? `${time} · ${decimal(mv / 1000, 2)} V` : time
}

// One row per charge, newest first: when it was unplugged, how long it lasted, its drain per day,
// and how much the percent fell right after unplugging. Orange: drained much faster than usual.
function Charges({ history }: { history: History }) {
  const cycles = history.cycles
  if (!cycles.length) return <div className="strip-popup-empty">{t('No charge seen yet: shown after the mouse is next unplugged')}</div>
  return (
    <table className="battery-popup-charges">
      <thead>
        <tr>
          <th>{t('Unplugged')}</th>
          <th>{t('Lasted')}</th>
          <th>{t('Per day')}</th>
          <th title={t('How much the percent fell in the hour after unplugging (it reads high on the charger)')}>{t('Jump')}</th>
        </tr>
      </thead>
      <tbody>
        {cycles
          .slice(-ROWS)
          .reverse()
          .map((cycle) => {
            const rate = perDay(cycle)
            const lasted = cycle.end - cycle.unplugged
            const length = lasted >= DAY ? t('{n} d', { n: Math.round(lasted / DAY) }) : t('{n} h', { n: Math.round(lasted / HOUR) })
            const fall = jump(cycle)
            return (
              <tr key={cycle.unplugged}>
                <td>{dayMonth(cycle.unplugged)}</td>
                <td>{cycle.done ? length : t('{length} (now)', { length })}</td>
                <td className={drainedFast(cycle, cycles) ? 'fast' : undefined}>{rate == null ? '–' : rateText(rate)}</td>
                <td>{fall == null ? '–' : fall > 0 ? `−${percentText(fall)}` : percentText(0)}</td>
              </tr>
            )
          })}
      </tbody>
    </table>
  )
}
