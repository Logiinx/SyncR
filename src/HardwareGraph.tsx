import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Cpu, Settings } from 'lucide-react'
import { clockTime } from './dates'
import { HOT_SENSORS, nextHeat, storedHardware, toFahrenheit, type HardwareReadings, type HotSensor, type MenuChoice } from './hardware'
import type { AppsAnswer } from './hardwareApps'
import { findJumps, type Jump } from './hardwareCauses'
import { addReading, highest, HISTORY_KEY, loadHistory, scale, sliceAt, slices, sliceTime, SPANS, type HistorySensor, type Span } from './hardwareHistory'
import { marksOf, storyOf, withAnswer, type BusyApp, type Seen, type Story } from './hardwareStory'
import { decimal, percentText, t } from './i18n'
import { read, write } from './localState'
import StripPopup, { type Anchor } from './StripPopup'
import { FillSwitch } from './tabLines'
import { DayTimes, GRAPH_H, GRAPH_W, levelY, TimeGraph } from './TimeGraph'

// The Hardware widget's graph (PC; mockups .claude/mockups/hardware-graph.html, look A, and
// hardware-causes.html, look A): the ticked temperatures, power or loads over the last hour or 24
// hours, now and at their peak. A click freezes the moment under the mouse. Opened by a left click on
// the widget or from its menu, in the menu's window (widgetMenu.tsx), by the widget (StripPopup).
// Its frame, times and midnight line are shared with the mouse battery's graph (TimeGraph.tsx).
// The history comes from localStorage (the main window writes it); while it's open, the latest
// readings are added here. The busy apps are in the encrypted database, which this window can't open:
// it asks the main window, which answers through Rust (hardwareApps.ts, widget_menu.rs), not while
// SyncR is locked. Arrows under the graph: the big jumps (hardwareCauses.ts); under them, what
// caused the one pointed at, and the busiest apps then (hardwareStory.ts).

type View = 'temperatures' | 'power' | 'load'
type SpanName = keyof typeof SPANS
const VIEW_KEY = 'syncr.hardware.graph' // this PC only, like the next one
const SPAN_KEY = 'syncr.hardware.graphSpan'
const VIEWS: Record<View, HistorySensor[]> = {
  temperatures: ['cpuTemp', 'gpuTemp', 'gpuMemTemp'],
  power: ['cpuPower', 'gpuPower'],
  load: ['cpuLoad', 'gpuLoad'],
}
const LEFT = 30 // for the numbers of the lines
const MARKS = 12 // the arrows' own line, between the graph and its times
const NEAR = 5 // px: the mouse this close to a jump is right on it
const MINUTE = 60 * 1000
const ASK_APPS = 5000 // ms: as often as they're read (hardware_apps.rs)

declare global {
  interface Window {
    hardwareGraphApps?: (answer: AppsAnswer) => void // called by Rust with the main window's answer
  }
}

interface Props {
  anchor: Anchor | null // the widget, screen pixels from the window's corner (null: by the mouse)
  x: number // the mouse, CSS pixels
  y: number
  send: (action: 'choice', choice: MenuChoice) => Promise<void>
  onSettings: () => void
  onClose: () => void
}

const HEAT_CLASS = ['', 'warm', 'hot']
const isHot = (sensor: HistorySensor): sensor is HotSensor => (HOT_SENSORS as readonly string[]).includes(sensor)
const name = (sensor: HistorySensor) => (sensor.startsWith('cpu') ? t('CPU') : sensor === 'gpuMemTemp' ? t('GPU memory') : t('GPU'))

export default function HardwareGraph({ anchor, x, y, send, onSettings, onClose }: Props) {
  const [settings] = useState(storedHardware)
  const [rows, setRows] = useState(loadHistory)
  const [live, setLive] = useState<HardwareReadings | null>(null)
  const [heat, setHeat] = useState<Partial<Record<HotSensor, number>>>({}) // the colors of the readings now, as on the widget
  const [hover, setHover] = useState<number | null>(null) // the slice under the mouse
  const [frozen, setFrozen] = useState<number | null>(null) // the moment kept by a click (its slice's start)
  const [spanName, setSpanName] = useState<SpanName>(() => (read<SpanName>(SPAN_KEY, 'day') === 'hour' ? 'hour' : 'day'))
  // The last one looked at, or the first with something to show
  const [view, setView] = useState<View>(() => {
    const all = Object.keys(VIEWS) as View[]
    const stored = read<View>(VIEW_KEY, 'temperatures')
    const saved = all.includes(stored) ? stored : 'temperatures'
    return [saved, ...all].find((one) => VIEWS[one].some((sensor) => settings.shown.includes(sensor) || highest(rows, sensor))) ?? saved
  })

  // The main window saves its history every 5 minutes: asked for now, so the last ones are there too
  useEffect(() => {
    void send('choice', { saveHistory: true })
    const onStorage = (e: StorageEvent) => e.key === HISTORY_KEY && setRows(loadHistory())
    addEventListener('storage', onStorage)
    return () => removeEventListener('storage', onStorage)
  }, [send])

  useEffect(() => {
    let gone = false
    const add = (now: HardwareReadings | null) => {
      if (gone || !now) return
      setLive(now)
      setRows((before) => addReading(before, now, settings.shown))
      setHeat((before) => Object.fromEntries(HOT_SENSORS.map((sensor) => [sensor, now[sensor] === null ? 0 : nextHeat(before[sensor] ?? 0, now[sensor], settings.limits[sensor])])))
    }
    const ask = () => invoke<HardwareReadings | null>('hardware_readings').then(add, console.error)
    void ask()
    const timer = setInterval(ask, settings.everyMs)
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [settings])

  // The busy apps: all of them, then only what's new
  const [apps, setApps] = useState<Seen | 'locked' | null>(null) // null: no answer yet
  useEffect(() => {
    let since = 0
    window.hardwareGraphApps = (answer) => {
      since = answer.locked ? 0 : (answer.minutes[answer.minutes.length - 1]?.minute ?? since)
      setApps((before) => (answer.locked ? 'locked' : withAnswer(before === 'locked' ? null : before, answer)))
    }
    const ask = () => void send('choice', { apps: since })
    ask()
    const timer = setInterval(ask, ASK_APPS)
    return () => {
      window.hardwareGraphApps = undefined
      clearInterval(timer)
    }
  }, [send])
  // About 4 ms for a whole day
  const jumps = useMemo(() => (apps === null || apps === 'locked' ? [] : findJumps(rows, apps.minutes)), [rows, apps])

  function choose(next: View) {
    setView(next)
    write(VIEW_KEY, next)
  }

  const span = SPANS[spanName]
  const now = Math.max(Date.now(), live?.at ?? 0)
  const slice = sliceTime(span.count - 1, now, span) // the graph moves on every minute, or every 5
  // The frozen moment stays the same one while the graph moves on, until it leaves it on the left
  const frozenIndex = frozen === null ? -1 : sliceAt(frozen, slice, span)
  const isFrozen = frozenIndex >= 0
  const index = isFrozen ? frozenIndex : hover // the slice the numbers are from; null: now

  function chooseSpan(next: SpanName) {
    setSpanName(next)
    write(SPAN_KEY, next)
    setHover(null) // switched from the keyboard, the mouse still over the graph: another slice there
    if (frozen !== null && sliceAt(frozen, now, SPANS[next]) < 0) setFrozen(null)
  }

  // What happened at that moment
  const minute = Math.floor(now / MINUTE)
  const story = useMemo((): Story => {
    const none = { note: '', jump: null, cpu: [], gpu: [] }
    if (apps === null) return { title: '', ...none }
    if (apps === 'locked') return { ...none, title: t('SyncR is locked'), note: t('Unlock it to see which apps were busy') }
    const at = index ?? span.count - 1
    // Now, or the slice we're in, which may have just begun: the last minute counts too
    const from = Math.floor(sliceTime(at, slice, span) / MINUTE)
    const start = index === null ? minute - 1 : at === span.count - 1 ? Math.min(from, minute - 1) : from
    const there = index === null ? [] : jumps.filter((jump) => sliceAt(jump.minute * MINUTE, slice, span) === index)
    const jump = there.reduce<Jump | null>((best, one) => (best && best.size >= one.size ? best : one), null)
    const end = from + span.slice - 1
    return storyOf(apps, start, end, { jump, now: index === null, recorded: rows.some((row) => row[0] >= from && row[0] <= end) })
  }, [apps, jumps, rows, index, slice, span, minute])

  // ← → move the frozen moment, one slice at a time
  useEffect(() => {
    if (!isFrozen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      const next = frozenIndex + (e.key === 'ArrowLeft' ? -1 : 1)
      setFrozen(sliceTime(Math.max(0, Math.min(span.count - 1, next)), slice, span))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [isFrozen, frozenIndex, slice, span])

  const lines = useMemo(
    () =>
      VIEWS[view].flatMap((sensor) => {
        const peak = highest(rows, sensor, sliceTime(0, slice, span))
        return peak ? [{ sensor, peak, values: slices(rows, sensor, slice, span) }] : []
      }),
    [rows, view, slice, span],
  )
  function emptyText() {
    if (VIEWS[view].some((sensor) => highest(rows, sensor))) return t('Nothing recorded in the last hour')
    if (VIEWS[view].some((sensor) => settings.shown.includes(sensor))) return t('Nothing recorded yet')
    if (view === 'power') return t('Nothing yet: tick a Power line in the widget’s menu, What to show.')
    if (view === 'load') return t('Nothing yet: tick a Load line in the widget’s menu, What to show.')
    return t('Nothing yet: tick a temperature in the widget’s menu, What to show.')
  }
  const text = (sensor: HistorySensor, n: number | null) => {
    if (n === null) return '—'
    if (sensor.endsWith('Load')) return percentText(decimal(n, 0))
    if (!isHot(sensor)) return t('{n} W', { n: decimal(n, 0) })
    return settings.fahrenheit ? t('{n} °F', { n: decimal(toFahrenheit(n), 0) }) : t('{n} °C', { n: decimal(n, 0) })
  }
  // From the rounded number: "75 °C" with the limit at 75 is orange, never white
  const heatClass = (sensor: HistorySensor, n: number | null) =>
    n === null || !settings.hot || !isHot(sensor) ? '' : HEAT_CLASS[nextHeat(0, Math.round(n), settings.limits[sensor])]
  const nowClass = (sensor: HistorySensor) => (settings.hot && isHot(sensor) ? HEAT_CLASS[heat[sensor] ?? 0] : '')

  return (
    <StripPopup anchor={anchor} x={x} y={y} className="hardware-graph" below onEscape={isFrozen ? () => setFrozen(null) : onClose} onClose={onClose}>
      <div className="strip-popup-head">
        <Cpu size={16} />
        <span>{t('Hardware monitor')}</span>
        <button className="icon-button" title={t('Hardware monitor settings')} onClick={onSettings}>
          <Settings size={15} />
        </button>
      </div>
      {lines.length > 0 && (
        <table className="hardware-graph-values">
          <thead>
            <tr>
              <th>{index === null ? t('Now') : clockTime(sliceTime(index, slice, span))}</th>
              <th />
              <th>{t('Peak')}</th>
              <th>{t('at|time')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ sensor, peak, values }) => {
              const value = index !== null ? values[index] : settings.shown.includes(sensor) ? (live?.[sensor] ?? null) : null
              return (
                <tr key={sensor}>
                  <td>
                    <i className={`key ${sensor}`} />
                    {name(sensor)}
                  </td>
                  <td className={index !== null ? heatClass(sensor, value) : nowClass(sensor)}>{text(sensor, value)}</td>
                  <td className={heatClass(sensor, peak.value)}>{text(sensor, peak.value)}</td>
                  <td>{clockTime(peak.at)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <div className="strip-popup-view">
        <FillSwitch
          className="strip-popup-switch"
          label={t('Time shown')}
          value={spanName}
          onChange={chooseSpan}
          options={[
            { value: 'hour', label: t('1 h'), title: t('Last hour') },
            { value: 'day', label: t('24 h'), title: t('Last 24 h') },
          ]}
        />
        <FillSwitch
          className="strip-popup-switch"
          label={t('Shown')}
          value={view}
          onChange={choose}
          options={[
            { value: 'temperatures', label: t('Temperatures') },
            { value: 'power', label: t('Power|graph') },
            { value: 'load', label: t('Load') },
          ]}
        />
      </div>
      {lines.length > 0 ? (
        <>
          <Graph
            lines={lines}
            view={view}
            span={span}
            slice={slice}
            fahrenheit={settings.fahrenheit}
            index={index}
            frozen={isFrozen}
            jumps={jumps}
            onHover={setHover}
            onPress={(pressed) => setFrozen(isFrozen ? null : sliceTime(pressed, slice, span))}
          />
          <Why story={story} at={index === null ? null : story.jump ? story.jump.minute * MINUTE : sliceTime(index, slice, span)} />
          <div className="hardware-graph-hint">{isFrozen ? t('Frozen · ← → to move · Esc to let go') : t('Click the graph to freeze a moment')}</div>
        </>
      ) : (
        <div className="strip-popup-empty">{emptyText()}</div>
      )}
    </StripPopup>
  )
}

const ARROW = { up: 'M0 7h8l-4-7z', down: 'M0 0h8l-4 7z' }

// The moment in words, then its 3 busiest apps for the CPU and the GPU. Always the same height, so
// nothing moves while the mouse does. at: null: now
function Why({ story, at }: { story: Story; at: number | null }) {
  const column = (sensor: 'cpuLoad' | 'gpuLoad', apps: BusyApp[]) => (
    <div>
      <div className="dim">
        <i className={`key ${sensor}`} />
        {name(sensor)}
      </div>
      {apps.length === 0 && <div className="dim">—</div>}
      {apps.map((app) => (
        <div key={app.name} className="busy-app" title={app.real}>
          <span>{app.name}</span>
          <span>{percentText(decimal(app.percent, 0))}</span>
        </div>
      ))}
    </div>
  )
  return (
    <div className="hardware-graph-why">
      <div className="title">
        {story.jump && (
          <svg width={8} height={7} viewBox="0 0 8 7">
            <path d={story.jump.up ? ARROW.up : ARROW.down} />
          </svg>
        )}
        <span title={story.real ? `${story.title}\n${story.real}` : story.title}>{story.title}</span>
        <time>{at === null ? t('Now') : clockTime(at)}</time>
      </div>
      <div className="note">{story.note}</div>
      <div className="apps">
        {column('cpuLoad', story.cpu)}
        {column('gpuLoad', story.gpu)}
      </div>
    </div>
  )
}

interface Line {
  sensor: HistorySensor
  peak: { value: number; at: number }
  values: (number | null)[] // one per slice
}

interface GraphProps {
  lines: Line[]
  view: View
  span: Span
  slice: number // when the last slice starts
  fahrenheit: boolean
  index: number | null // the slice under the mouse, or the frozen one
  frozen: boolean
  jumps: Jump[]
  onHover: (index: number | null) => void
  onPress: (index: number) => void
}

// One line per reading, broken where nothing was recorded (PC asleep, module off), with a dot on
// its peak (the dots are on the moment under the mouse, or the frozen one, instead). Under them, an
// arrow per big jump.
function Graph({ lines, view, span, slice, fahrenheit, index, frozen, jumps, onHover, onPress }: GraphProps) {
  const degrees = view === 'temperatures'
  const shown = (n: number) => (fahrenheit && degrees ? toFahrenheit(n) : n)
  const all = lines.flatMap(({ values }) => values.filter((n) => n !== null)).map(shown)
  const levels =
    view === 'load' ? { low: 0, high: 100, step: 25 } : scale(all.length > 0 ? all : [0], degrees ? [fahrenheit ? 40 : 20] : [20, 50, 100, 200], !degrees)
  const xOf = (i: number) => LEFT + (i / (span.count - 1)) * (GRAPH_W - LEFT)
  const yOf = (n: number) => levelY(levels, shown(n))
  const placed = jumps.flatMap((jump) => {
    const at = sliceAt(jump.minute * MINUTE, slice, span)
    return at < 0 || at >= span.count ? [] : [{ jump, at, x: xOf(at) }]
  })
  // Near a jump: right on it, a pixel is too thin to aim at
  const indexOf = (place: number) => {
    const x = LEFT + place * (GRAPH_W - LEFT)
    const nearest = placed.reduce<(typeof placed)[number] | null>((best, one) => (best && Math.abs(best.x - x) <= Math.abs(one.x - x) ? best : one), null)
    return nearest && Math.abs(nearest.x - x) <= NEAR ? nearest.at : Math.round(place * (span.count - 1))
  }

  // "h0": a slice alone between two holes still shows, as a dot (round ends)
  const path = (values: (number | null)[]) =>
    values.map((n, i) => (n === null ? '' : `${i > 0 && values[i - 1] !== null ? 'L' : 'M'}${xOf(i).toFixed(1)} ${yOf(n).toFixed(1)}h0`)).join('')

  return (
    <TimeGraph
      left={LEFT}
      levels={levels}
      levelText={(level) => (degrees ? `${decimal(level, 0)}°` : decimal(level, 0))}
      onPoint={(place) => onHover(place === null ? null : indexOf(place))}
      onPress={(place) => onPress(indexOf(place))}
      marks={MARKS}
    >
      <DayTimes from={sliceTime(0, slice, span)} to={slice} left={LEFT} every={span === SPANS.hour ? 15 : undefined} marks={MARKS} />
      {lines.map(({ sensor, values }) => (
        <path key={sensor} className={`line ${sensor}`} d={path(values)} />
      ))}
      {index !== null && <line className={frozen ? 'hover frozen' : 'hover'} x1={xOf(index)} x2={xOf(index)} y1={2} y2={GRAPH_H - 2} />}
      {lines.map(({ sensor, values, peak }) => {
        const at = index ?? sliceAt(peak.at, slice, span)
        const n = values[at] ?? null
        return n === null ? null : <circle key={sensor} className={`dot ${sensor}`} cx={xOf(at)} cy={yOf(n)} r={4} />
      })}
      {marksOf(placed).map(({ x, up, jumps }) => (
        <path
          key={jumps[0].minute}
          className={placed.some(({ jump, at }) => at === index && jumps.includes(jump)) ? 'mark on' : 'mark'}
          d={up ? ARROW.up : ARROW.down}
          transform={`translate(${x - 4} ${GRAPH_H + 2})`}
        />
      ))}
    </TimeGraph>
  )
}
