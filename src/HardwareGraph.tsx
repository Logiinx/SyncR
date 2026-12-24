import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Cpu, Settings } from 'lucide-react'
import { clockTime } from './dates'
import { HOT_SENSORS, nextHeat, storedHardware, toFahrenheit, type HardwareReadings, type HotSensor, type MenuChoice } from './hardware'
import { addReading, highest, HISTORY_KEY, loadHistory, scale, sliceAt, slices, sliceTime, SPANS, type HistorySensor, type Span } from './hardwareHistory'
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
// readings are added here.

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
    if (frozen !== null && sliceAt(frozen, now, SPANS[next]) < 0) setFrozen(null)
  }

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
            onHover={setHover}
            onPress={(pressed) => setFrozen(isFrozen ? null : sliceTime(pressed, slice, span))}
          />
          <div className="hardware-graph-hint">{isFrozen ? t('Frozen · ← → to move · Esc to let go') : t('Click the graph to freeze a moment')}</div>
        </>
      ) : (
        <div className="strip-popup-empty">{emptyText()}</div>
      )}
    </StripPopup>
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
  onHover: (index: number | null) => void
  onPress: (index: number) => void
}

// One line per reading, broken where nothing was recorded (PC asleep, module off), with a dot on
// its peak (the dots are on the moment under the mouse, or the frozen one, instead)
function Graph({ lines, view, span, slice, fahrenheit, index, frozen, onHover, onPress }: GraphProps) {
  const degrees = view === 'temperatures'
  const shown = (n: number) => (fahrenheit && degrees ? toFahrenheit(n) : n)
  const all = lines.flatMap(({ values }) => values.filter((n) => n !== null)).map(shown)
  const levels =
    view === 'load' ? { low: 0, high: 100, step: 25 } : scale(all.length > 0 ? all : [0], degrees ? [fahrenheit ? 40 : 20] : [20, 50, 100, 200], !degrees)
  const xOf = (i: number) => LEFT + (i / (span.count - 1)) * (GRAPH_W - LEFT)
  const yOf = (n: number) => levelY(levels, shown(n))
  const indexOf = (place: number) => Math.round(place * (span.count - 1))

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
    >
      <DayTimes from={sliceTime(0, slice, span)} to={slice} left={LEFT} every={span === SPANS.hour ? 15 : undefined} />
      {lines.map(({ sensor, values }) => (
        <path key={sensor} className={`line ${sensor}`} d={path(values)} />
      ))}
      {index !== null && <line className={frozen ? 'hover frozen' : 'hover'} x1={xOf(index)} x2={xOf(index)} y1={2} y2={GRAPH_H - 2} />}
      {lines.map(({ sensor, values, peak }) => {
        const at = index ?? sliceAt(peak.at, slice, span)
        const n = values[at] ?? null
        return n === null ? null : <circle key={sensor} className={`dot ${sensor}`} cx={xOf(at)} cy={yOf(n)} r={4} />
      })}
    </TimeGraph>
  )
}
