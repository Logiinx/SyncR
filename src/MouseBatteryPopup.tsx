import { useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from './invoke'
import { Mouse, Settings, Zap } from 'lucide-react'
import { decimal, lowerFirst, percentText, t } from './i18n'
import { ageText, clockTime, dayMonth, nearDay, weekdayDay, weekdayShort } from './dates'
import StripPopup, { type Anchor } from './StripPopup'
import { FillSwitch } from './tabLines'
import { DayTimes, GRAPH_H, GRAPH_PAD, GRAPH_W, levelY, TimeGraph, TimeLabel } from './TimeGraph'
import { lowNow, readingTime, savedLow, timeLeftText, type MouseBatteryStatus } from './mouseBattery'
import {
  chargeStart,
  chargingSince,
  correctedNow,
  drainedFast,
  fullAt,
  graphParts,
  HISTORY_KEY,
  jump,
  lastCharged,
  lineAt,
  loadHistory,
  momentAt,
  percentScale,
  shownReadings,
  smoothed,
  timeLeft,
  type History,
  type Moment,
  type Reading,
  type TimeLeft,
} from './mouseBatteryHistory'

// The mouse battery strip's pop-up (PC; mockups in .claude/mockups: mouse-battery-flyout.html, part 3;
// the graph and its buttons: mouse-battery-graph-2.html, B, buttons A; when it gets low:
// mouse-battery-time-left.html, A): opened by a left click on the strip, in the widget menu's window
// (widgetMenu.tsx, widget_menu.rs), just above the strip (StripPopup). Name and ⚙ (Settings → Mouse
// battery), the percent and its bar, when it gets low, then what the buttons choose, always the same
// height: since the last charge (each time it opens), the last 24 h or 7 days, or one row per charge.
// The mouse over a graph: the percent and its bar are those of that moment, the estimate's too. The
// history comes from localStorage (the main window writes it).

type View = 'charge' | 'day' | 'week' | 'charges'
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const MINUTE = 60 * 1000
const LEFT = 38 // the graph's room for "100 %"
const GUESS_ROOM = 0.4 * DAY // after the end of the guess
const CHARGE_ROOM = 3 * HOUR // before the last charge: its rise shows
const DAY_ROOM = 48 // px a day needs under the graph: "Sat 28", else "Sat", else "Sa"
const SHORT_ROOM = 28
const LETTERS_ROOM = 16
const LOW_ROOM = 70 // px for "Low Tue 29"
const ESTIMATE_ROOM = 60 // px for "Estimate"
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
  const [view, setView] = useState<View>('charge')
  const [hover, setHover] = useState<number | null>(null) // the time under the mouse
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
  const smoothHistory = useMemo(() => smoothed(shownHistory), [shownHistory])
  const began = useMemo(() => {
    const at = chargeStart(history)
    // Charged with the PC off: nobody knows when it rose, so no room before for a rise
    return at === null || !history.readings.some((r) => r.at === at && r.charging) ? at : at - CHARGE_ROOM
  }, [history])

  const now = Date.now()
  const pointed = hover === null ? null : momentAt(history.readings, shownHistory, left?.path ?? [], hover, now)
  const said = pointed?.kind === 'reading' ? pointed.said : null
  const percent = pointed ? Math.round(pointed.percent) : shown
  const corrects = said ? percent !== said.percent : pointed ? pointed.kind === 'guess' : corrected != null // shown with a "~"
  const red = pointed ? pointed.kind !== 'guess' && !said?.charging && percent <= low : isLow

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
        <span className="battery-popup-percent">{last ? `${corrects ? '~' : ''}${percentText(percent)}` : '–'}</span>
        {pointed ? (
          <span className="battery-popup-pointed">
            {said && corrects && <div>{t('(reads {percent})', { percent: percentText(said.percent) })}</div>}
            {pointed.kind === 'asleep' && <div>{t('Asleep or PC off')}</div>}
            {pointed.kind === 'guess' && <div className="guess">{t('Estimate')}</div>}
            <div>{pointedText(pointed)}</div>
          </span>
        ) : (
          <>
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
        <i className={pointed?.kind === 'guess' ? 'guess' : undefined} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
      </div>
      <div className="battery-popup-lines">
        {lines.map((line, index) => (
          <div key={index} className={line.dim ? 'dim' : undefined}>
            {line.text}
          </div>
        ))}
      </div>
      <div className="strip-popup-view">
        <FillSwitch
          className="strip-popup-switch"
          label={t('Shown')}
          value={view}
          onChange={choose}
          options={[
            { value: 'charge', label: t('This charge'), title: t('Since the last charge') },
            { value: 'day', label: t('24 h'), title: t('Last 24 h') },
            { value: 'week', label: t('7 days'), title: t('Last 7 days') },
          ]}
        />
        <FillSwitch className="strip-popup-switch" value={view} onChange={choose} options={[{ value: 'charges', label: t('Charges'), title: t('Last charges') }]} />
      </div>
      <div className="battery-popup-view">
        {view === 'charges' ? (
          <Charges history={history} />
        ) : view === 'day' && last && last.at < now - DAY ? (
          <div className="strip-popup-empty">{t('Nothing recorded in the last 24 h')}</div>
        ) : (
          <Graph
            readings={view === 'day' ? shownHistory : smoothHistory}
            from={view === 'day' ? now - DAY : view === 'week' || began === null ? now - 7 * DAY : began}
            zoomed={view === 'day'}
            left={left}
            low={low}
            pointed={pointed}
            onPoint={setHover}
          />
        )}
      </div>
    </StripPopup>
  )
}

// The percent over time, in the frame shared with the Hardware graph: a line (thinner where nothing
// was read), the charging times as a bar with a bolt at the bottom, your low level in red with its
// number, a dot on the latest reading or the moment under the mouse. zoomed (the 24 h): in steps, on
// the day's percents. Else from 0 to 100 %, filled, and after a line at now, dashed, the estimate
// down to the low level, up to 7 days ahead, on the same time scale. The line is corrected for the
// charger (shownReadings).
function Graph({ readings, from, zoomed, left, low, pointed, onPoint }: { readings: Reading[]; from: number; zoomed: boolean; left: TimeLeft | null; low: number; pointed: Moment | null; onPoint: (at: number | null) => void }) {
  const now = Date.now()
  const last = readings[readings.length - 1] as Reading | undefined
  const ahead = !zoomed && last && left?.path.length ? left : null
  const to = ahead ? Math.min(ahead.at + GUESS_ROOM, now + 7 * DAY) : now
  from = Math.min(from, to - DAY) // just charged, and no past charge to guess from
  // The guess: from the latest reading down to the low level (a little room after it), or as far as
  // the graph goes
  const guess: [number, number][] = ahead ? cutAt([[Math.max(last!.at, from), last!.percent], ...ahead.path], to) : []
  const { stretches, charging } = useMemo(() => graphParts(readings, from, now), [readings, Math.floor(from / MINUTE), Math.floor(now / MINUTE)])
  const line = stretches.flat()
  const levels = zoomed ? percentScale(line.map((r) => r.percent)) : { low: 0, high: 100, step: 50 }
  const xOf = (at: number) => LEFT + ((at - from) / (to - from)) * (GRAPH_W - LEFT)
  const yOf = (percent: number) => levelY(levels, Math.max(0, Math.min(100, percent)))
  const pointsOf = (list: [number, number][]) => list.map(([at, percent]) => `${xOf(at).toFixed(1)},${yOf(percent).toFixed(1)}`).join(' ')
  const points = (list: Reading[]) => pointsOf(list.map((r) => [r.at, r.percent]))
  const bottom = GRAPH_H - GRAPH_PAD
  const under = (list: [number, number][]) => `${xOf(list[0][0]).toFixed(1)},${bottom} ${pointsOf(list)} ${xOf(list[list.length - 1][0]).toFixed(1)},${bottom}`
  const lowShown = low >= levels.low && low <= levels.high
  const end = guess.length ? guess[guess.length - 1][0] : now // the last moment there's something to say about
  const latest = last && last.at >= from ? last : null
  const before = (at: number, px: number) => at - (px / (GRAPH_W - LEFT)) * (to - from)
  const drawn = [...line.map((r): [number, number] => [r.at, r.percent]), ...guess]
  // The day it gets low, by the end of the guess: under the red line, or above the dashed one when
  // there's no room there (a level near 0, a charge's bolt)
  const lowDay = ahead && ahead.at <= to ? { x: Math.min(xOf(ahead.at) + 4, GRAPH_W), y: 0 } : null
  if (lowDay) {
    const start = before(ahead!.at, LOW_ROOM)
    lowDay.y = low >= 15 && !charging.some(([, stop]) => stop > start) ? yOf(low) + 14 : Math.max(GRAPH_PAD + 26, yOf(lineAt(drawn, start)) - 5)
  }
  // "Estimate" in the top right corner, which the line leaves free as it goes down (else, at the bottom)
  const cornerFree = guess.length > 0 && lineAt(drawn, before(to, ESTIMATE_ROOM)) < 80
  const mark = pointed && { x: xOf(pointed.at), y: yOf(pointed.kind === 'guess' ? pointed.percent : lineAt(line.map((r) => [r.at, r.percent]), pointed.at)) }

  return (
    <TimeGraph
      left={LEFT}
      levels={levels}
      levelText={(level) => percentText(level)}
      over={lowShown ? low : undefined}
      onPoint={(place) => onPoint(place === null ? null : Math.min(from + place * (to - from), end))}
    >
      {zoomed ? <DayTimes from={from} to={to} left={LEFT} /> : <WeekTimes from={from} to={to} />}
      {!zoomed && line.length > 0 && <polygon className="under" points={under(line.map((r) => [r.at, r.percent]))} />}
      {guess.length > 0 && <polygon className="under guess" points={under(guess)} />}
      {lowShown && (
        <>
          <line className="low" x1={LEFT} x2={GRAPH_W} y1={yOf(low)} y2={yOf(low)} />
          <text className="low" x={LEFT - 6} y={yOf(low) + 4} textAnchor="end">
            {percentText(low)}
          </text>
        </>
      )}
      {mark && <line className="hover" x1={mark.x} x2={mark.x} y1={2} y2={GRAPH_H - 2} />}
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
      {guess.length > 0 && (
        <>
          <polyline className="ahead" points={pointsOf(guess)} />
          <line className="now" x1={xOf(now)} x2={xOf(now)} y1={GRAPH_PAD} y2={bottom} />
          <text x={GRAPH_W} y={cornerFree ? GRAPH_PAD + 12 : bottom - 6} textAnchor="end">
            {t('Estimate')}
          </text>
        </>
      )}
      {lowDay && (
        <text className="lit" x={lowDay.x} y={lowDay.y} textAnchor="end">
          {t('Low {day}', { day: weekdayDay(ahead!.at) })}
        </text>
      )}
      {latest && (!pointed || pointed.kind === 'guess') && <circle className="dot" cx={xOf(latest.at)} cy={yOf(latest.percent)} r={4} />}
      {mark && <circle className={pointed!.kind === 'guess' ? 'dot open' : 'dot'} cx={mark.x} cy={mark.y} r={4} />}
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

// Under the days: a line at each midnight, and each day's name, today's lit: as much of it as fits, or
// past 17 days or so only some of them. In the middle of its day, or of the part shown (none when
// that's too narrow).
function WeekTimes({ from, to }: { from: number; to: number }) {
  const xOf = (at: number) => LEFT + ((at - from) / (to - from)) * (GRAPH_W - LEFT)
  const room = xOf(from + DAY) - LEFT
  const every = room < LETTERS_ROOM ? Math.ceil(DAY_ROOM / room) : 1
  const [need, name] =
    room >= DAY_ROOM || every > 1 ? [Math.min(room, DAY_ROOM), weekdayDay] : room >= SHORT_ROOM ? [SHORT_ROOM, weekdayShort] : [LETTERS_ROOM, (at: number) => weekdayShort(at, 2)]
  const days: number[] = []
  const day = new Date(from)
  day.setHours(0, 0, 0, 0)
  for (; day.getTime() <= to; day.setDate(day.getDate() + 1)) days.push(day.getTime())
  const today = new Date().setHours(0, 0, 0, 0)
  return days.map((at, index) => {
    if (index % every) return null
    const [start, end] = [Math.max(LEFT, xOf(at)), Math.min(GRAPH_W, xOf(at + DAY))]
    return (
      <g key={at}>
        {at > from && <line className="grid" x1={start} x2={start} y1={GRAPH_PAD} y2={GRAPH_H - GRAPH_PAD} />}
        {end - start >= need - 1 && (
          <TimeLabel x={(start + end) / 2} left={LEFT} lit={at === today}>
            {name(at)}
          </TimeLabel>
        )}
      </g>
    )
  })
}

// Right of the percent, for the moment under the mouse: "Yesterday, 14:32 · 3.80 V", "Yesterday,
// 21:46 – 09:05" (asleep), "Sat 26, evening" (the estimate misses by about 5 h: no hour)
function pointedText(moment: Moment) {
  if (moment.kind === 'guess') return `${nearDay(moment.at) ?? weekdayDay(moment.at)}, ${dayPart(moment.at)}`
  if (moment.kind === 'asleep') return `${pointedTime(moment.from)} – ${moment.to - moment.from < DAY ? clockTime(moment.to) : pointedTime(moment.to)}`
  const { at, mv } = moment.said
  return mv > 0 ? `${pointedTime(at)} · ${decimal(mv / 1000, 2)} V` : pointedTime(at)
}

// "14:32" today, else "Yesterday, 14:32", "Sat 19, 14:32"
function pointedTime(at: number) {
  const near = nearDay(at)
  return near === t('Today') ? clockTime(at) : `${near ?? weekdayDay(at)}, ${clockTime(at)}`
}

function dayPart(at: number) {
  const hour = new Date(at).getHours()
  return hour < 6 ? t('early morning') : hour < 12 ? t('morning') : hour < 18 ? t('afternoon') : t('evening')
}

// One row per charge, newest first: when it was unplugged, how long it lasted, the hours the mouse
// was awake (mouse-battery-time-left.html, Charges A), and how much the percent fell right after
// unplugging. Orange: drained much faster than usual.
function Charges({ history }: { history: History }) {
  const cycles = history.cycles
  if (!cycles.length) return <div className="strip-popup-empty">{t('No charge seen yet: shown after the mouse is next unplugged')}</div>
  return (
    <table className="battery-popup-charges">
      <thead>
        <tr>
          <th>{t('Unplugged')}</th>
          <th>{t('Lasted')}</th>
          <th title={t('Hours the mouse was awake. Orange: the battery went down much faster than usual.')}>{t('Used')}</th>
          <th title={t('How much the percent fell in the hour after unplugging (it reads high on the charger)')}>{t('Jump')}</th>
        </tr>
      </thead>
      <tbody>
        {cycles
          .slice(-ROWS)
          .reverse()
          .map((cycle) => {
            const lasted = cycle.end - cycle.unplugged
            const length = lasted >= DAY ? t('{n} d', { n: Math.round(lasted / DAY) }) : t('{n} h', { n: Math.round(lasted / HOUR) })
            const fall = jump(cycle)
            return (
              <tr key={cycle.unplugged}>
                <td>{dayMonth(cycle.unplugged)}</td>
                <td>{cycle.done ? length : t('{length} (now)', { length })}</td>
                <td className={drainedFast(cycle, cycles) ? 'fast' : undefined}>{cycle.used == null ? '–' : t('{n} h', { n: Math.round(cycle.used) })}</td>
                <td>{fall == null ? '–' : fall > 0 ? `−${percentText(fall)}` : percentText(0)}</td>
              </tr>
            )
          })}
      </tbody>
    </table>
  )
}
