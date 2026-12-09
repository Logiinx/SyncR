import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Mouse, Settings, Zap } from 'lucide-react'
import { decimal, percentText, plural, t } from './i18n'
import { ageText, clockTime, dayMonth, dayTime, nearDay } from './dates'
import { read, write } from './localState'
import { placeMenu } from './menuPlace'
import { FillSwitch } from './tabLines'
import { savedLow, type MouseBatteryStatus } from './mouseBattery'
import {
  chargingSince,
  correctedNow,
  daysLeft,
  drainedFast,
  drainRate,
  fullAt,
  HISTORY_KEY,
  jump,
  lastCharged,
  loadHistory,
  perDay,
  shownReadings,
  type History,
  type Reading,
} from './mouseBatteryHistory'

// The mouse battery strip's pop-up (PC; mockup .claude/mockups/mouse-battery-flyout.html, part 3):
// opened by a left click on the strip, in the widget menu's window (widgetMenu.tsx, widget_menu.rs),
// just above the strip, right edges lined up. Name and ⚙ (Settings → Mouse battery), the percent
// and its bar, time left and drain, then a remembered switch: the last 7 days, the last 24 h with
// a guess ahead, or one row per charge. A click elsewhere (the strip too), Esc or another window
// taking the focus closes it. The history comes from localStorage (the main window writes it).

type View = 'week' | 'day' | 'charges'
const VIEW_KEY = 'syncr.mouseBattery.view' // this PC only
const HOUR = 3600 * 1000
const DAY = 24 * HOUR
const GAP = 8 // between the strip's top and the pop-up (CSS pixels)
const W = 268 // the graph, as wide as the pop-up's inside
const H = 70
const PAD = 5 // above 100 % and below 0 %, so the line and its dot aren't cut
const BREAK = 30 * 60 * 1000 // no reading for this long (PC off, mouse asleep): the line stops
const ROWS = 6 // charges shown

interface Anchor {
  left: number
  top: number
  right: number
  bottom: number
}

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])

  // Above the strip, right edges lined up (kept inside the screen); without the strip, by the mouse
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!box.current) return
    if (anchor) placeMenu(box.current, anchor.right / devicePixelRatio, anchor.top / devicePixelRatio - GAP, true, true)
    else placeMenu(box.current, x, y, true, true)
  })

  function choose(next: View) {
    setView(next)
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
  const days = charging ? null : daysLeft(history)
  const rate = charging ? null : drainRate(history)
  const since = charging ? chargingSince(history) : null
  const charged = lastCharged(history)
  const full = charging && last ? fullAt(history, last) : null
  const shownHistory = useMemo(() => shownReadings(history), [history])

  const lines: { text: string; dim?: boolean }[] = []
  if (!last) lines.push({ text: t('No answer yet'), dim: true })
  else if (charging) {
    if (since) lines.push({ text: t('Charging since {time}', { time: clockTime(since) }) })
    if (full != null) lines.push({ text: full > Date.now() ? t('Full around {time}', { time: clockTime(full) }) : t('Probably full') })
    if (corrected != null && last.percent > corrected)
      lines.push({ text: t('Reads about {percent} high while plugged in', { percent: percentText(last.percent - corrected) }), dim: true })
  } else if (days != null && rate != null) {
    lines.push({ text: `${timeLeftText(days)} · ${t('{percent} a day', { percent: rateText(rate) })}` })
  } else if (!asleep) lines.push({ text: t('Time left: known after a few hours of use'), dim: true })
  // The hour after unplugging: still sliding down from the charger's push
  if (last && !charging && corrected != null)
    lines.push({ text: t('Reads about {percent} high until it settles', { percent: percentText(last.percent - corrected) }), dim: true })
  if (last && !charging && charged) lines.push({ text: t('Last charged {when}', { when: lowerFirst(ageText(charged) ?? '') }), dim: true })
  if (last) lines.push({ text: t('Last reading {time} · {volts} V', { time: readingTime(last.at), volts: decimal(last.millivolts / 1000, 2) }), dim: true })

  const guess = view === 'day' && days != null && last ? days : null
  const title = view === 'week' ? t('Last 7 days') : view === 'charges' ? t('Last charges') : guess != null ? t('Last 24 h and guess') : t('Last 24 h')

  return (
    <div className="battery-popup-backdrop" onMouseDown={onClose} onContextMenu={(e) => e.preventDefault()}>
      <div
        ref={box}
        className={['battery-popup', isLow && 'low', asleep && 'asleep'].filter(Boolean).join(' ')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="battery-popup-head">
          <Mouse size={16} />
          <span>{t('Teevolution Terra Pro')}</span>
          <button className="icon-button" title={t('Mouse battery settings')} onClick={onSettings}>
            <Settings size={15} />
          </button>
        </div>
        <div className="battery-popup-big">
          <span className="battery-popup-percent">{last ? `${corrected != null ? '~' : ''}${percentText(shown)}` : '—'}</span>
          {corrected != null && last && <span className="battery-popup-reads">{t('(reads {percent})', { percent: percentText(last.percent) })}</span>}
          {/* The word is in the line below ("Charging since…"): here only the bolt, so "(reads …)" fits */}
          {charging && (
            <span className="battery-popup-state charging" title={t('Charging')}>
              <Zap size={18} />
            </span>
          )}
          {asleep && <span className="battery-popup-state">{t('Asleep or out of reach')}</span>}
        </div>
        <div className="battery-popup-bar">
          <i style={{ width: `${Math.max(0, Math.min(100, shown))}%` }} />
        </div>
        <div className="battery-popup-lines">
          {lines.map((line, index) => (
            <div key={index} className={line.dim ? 'dim' : undefined}>
              {line.text}
            </div>
          ))}
        </div>
        <div className="battery-popup-view">
          <span title={title}>{title}</span>
          <FillSwitch
            className="battery-popup-switch"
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
        ) : (
          <Graph readings={history.readings} shown={shownHistory} span={view === 'week' ? 7 * DAY : DAY} guess={guess} />
        )}
      </div>
    </div>
  )
}

// "About 9 days left", under a day "About 14 hours left"
function timeLeftText(days: number) {
  if (days >= 1) return plural(Math.round(days), 'About {n} day left', 'About {n} days left')
  return plural(Math.max(1, Math.round(days * 24)), 'About {n} hour left', 'About {n} hours left')
}

// "6%", under 1 % a day "0.5%"
const rateText = (rate: number) => (rate < 1 ? percentText(decimal(rate, 1)) : percentText(Math.round(rate)))

// "14:32" today, else "yesterday, 09:10" or "14 Oct 2026" (the mouse may have slept for days)
const readingTime = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? clockTime(at) : lowerFirst(dayTime(at, true)))

// ageText starts a line ("3 days ago"): here it ends one
const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1)

// The percent over time: a line (broken where there's no reading), the charging times shaded,
// a dot on the latest reading. guess (24 h only): days left, drawn dashed on the right half, from
// now down to empty (its own time scale, written under it). The line is corrected for the charger
// (shown, same order as readings); the mouse over it shows that reading's time, percent and voltage
// in place of the line under it.
function Graph({ readings: all, shown, span, guess }: { readings: Reading[]; shown: Reading[]; span: number; guess: number | null }) {
  const [hover, setHover] = useState<number | null>(null) // index in readings below
  const now = Date.now()
  const left = guess != null ? W / 2 : W // where "now" is
  const from = now - span
  const xOf = (at: number) => ((at - from) / span) * left
  const yOf = (percent: number) => PAD + ((100 - Math.max(0, Math.min(100, percent))) / 100) * (H - 2 * PAD)
  const first = all.findIndex((r) => r.at >= from - BREAK)
  const readings = first < 0 ? [] : shown.slice(first)
  const raw = first < 0 ? [] : all.slice(first)

  // Unbroken stretches of the line, and the charging times
  const stretches: Reading[][] = []
  const charging: [number, number][] = []
  readings.forEach((reading, index) => {
    const before = readings[index - 1]
    if (!before || reading.at - before.at > BREAK) stretches.push([])
    stretches[stretches.length - 1].push(reading)
    if (reading.charging) {
      const next = readings[index + 1]
      const end = next && next.at - reading.at <= BREAK ? next.at : Math.min(now, reading.at + BREAK)
      const open = charging[charging.length - 1]
      if (open && open[1] === reading.at) open[1] = end
      else charging.push([reading.at, end])
    }
  })
  const points = (list: Reading[]) => list.map((r) => `${xOf(Math.max(r.at, from)).toFixed(1)},${yOf(r.percent).toFixed(1)}`).join(' ')
  const last = readings[readings.length - 1]

  // The reading nearest the mouse (none on the guess, or past a gap in the line)
  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * W
    let best: number | null = null
    readings.forEach((r, index) => {
      if (r.at < from) return
      if (best == null || Math.abs(xOf(r.at) - x) < Math.abs(xOf(readings[best].at) - x)) best = index
    })
    setHover(best != null && x <= left + 4 && Math.abs(xOf(readings[best].at) - x) <= 12 ? best : null)
  }
  const pointed = hover != null ? readings[hover] : null

  return (
    <>
      <svg className="battery-popup-graph" width={W} height={H} viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {[0, 50, 100].map((percent) => (
          <line key={percent} x1={0} x2={W} y1={yOf(percent)} y2={yOf(percent)} className="grid" />
        ))}
        {charging.map(([start, end]) => (
          <rect key={start} className="charging" x={xOf(Math.max(start, from))} y={PAD} width={Math.max(1, xOf(end) - xOf(Math.max(start, from)))} height={H - 2 * PAD} />
        ))}
        {stretches.map((list) => (list.length > 1 ? <polyline key={list[0].at} className="line" points={points(list)} /> : null))}
        {guess != null && last && (
          <>
            <line className="now" x1={left} x2={left} y1={PAD} y2={H - PAD} />
            <line className="guess" x1={left} y1={yOf(last.percent)} x2={W} y2={yOf(0)} />
          </>
        )}
        {last && <circle className="dot" cx={xOf(last.at)} cy={yOf(last.percent)} r={3} />}
        {pointed && (
          <>
            <line className="hover" x1={xOf(pointed.at)} x2={xOf(pointed.at)} y1={PAD} y2={H - PAD} />
            <circle className="dot" cx={xOf(pointed.at)} cy={yOf(pointed.percent)} r={3} />
          </>
        )}
      </svg>
      <div className="battery-popup-foot">
        {pointed && hover != null ? (
          <span className="battery-popup-hover">{hoverText(pointed, raw[hover])}</span>
        ) : (
          <>
            <span>{span > DAY ? t('7 days ago') : t('24 h ago')}</span>
            <span>{t('Now')}</span>
            {guess != null && <span>{guessText(guess)}</span>}
          </>
        )}
      </div>
    </>
  )
}

// Under the graph, for the reading under the mouse: "yesterday, 14:32 · ~40% (reads 53%) · 3.80 V"
function hoverText(shown: Reading, raw: Reading) {
  const day = new Date(shown.at).toDateString() === new Date().toDateString() ? '' : `${lowerFirst(nearDay(shown.at) ?? dayMonth(shown.at))}, `
  const percent = Math.round(shown.percent)
  const value = percent === raw.percent ? percentText(percent) : `~${percentText(percent)} ${t('(reads {percent})', { percent: percentText(raw.percent) })}`
  const parts = [day + clockTime(shown.at), value]
  if (raw.mv > 0) parts.push(`${decimal(raw.mv / 1000, 2)} V`)
  return parts.join(' · ')
}

// Under the guess's right end: "~9 days", under a day "~14 h"
function guessText(days: number) {
  if (days >= 1) return plural(Math.round(days), '~{n} day', '~{n} days')
  return t('~{n} h', { n: Math.max(1, Math.round(days * 24)) })
}

// One row per charge, newest first: when it was unplugged, how long it lasted, its drain per day,
// and how much the percent fell right after unplugging. Orange: drained much faster than usual.
function Charges({ history }: { history: History }) {
  const cycles = history.cycles
  if (!cycles.length) return <div className="battery-popup-empty">{t('No charge seen yet: shown after the mouse is next unplugged')}</div>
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
                <td className={drainedFast(cycle, cycles) ? 'fast' : undefined}>{rate == null ? '—' : rateText(rate)}</td>
                <td>{fall == null ? '—' : fall > 0 ? `−${percentText(fall)}` : fall < 0 ? `+${percentText(-fall)}` : percentText(0)}</td>
              </tr>
            )
          })}
      </tbody>
    </table>
  )
}
