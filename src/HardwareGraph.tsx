import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Cpu, Settings } from 'lucide-react'
import { clockTime } from './dates'
import { HOT_SENSORS, nextHeat, storedHardware, type HardwareReadings, type HotSensor, type MenuChoice } from './hardware'
import { addReading, highest, HISTORY_KEY, loadHistory, scale, SLICES, slices, sliceTime, type HistorySensor } from './hardwareHistory'
import { decimal, t } from './i18n'
import { read, write } from './localState'
import StripPopup, { type Anchor } from './StripPopup'
import { FillSwitch } from './tabLines'

// The Hardware widget's graph (PC; mockup .claude/mockups/hardware-graph.html, look A): the ticked
// temperatures or power over the last 24 hours, now and at their peak. Opened by a left click on
// the widget or from its menu, in the menu's window (widgetMenu.tsx), by the widget (StripPopup).
// The history comes from localStorage (the main window writes it); while it's open, the latest
// readings are added here.

type View = 'temperatures' | 'power'
const VIEW_KEY = 'syncr.hardware.graph' // this PC only
const VIEWS: Record<View, HistorySensor[]> = {
  temperatures: ['cpuTemp', 'gpuTemp', 'gpuMemTemp'],
  power: ['cpuPower', 'gpuPower'],
}
const W = 306 // as wide as the pop-up's inside
const H = 120
const LEFT = 30 // for the numbers of the lines
const PAD = 6 // above the top line and below the bottom one
const HOURS = 4 // between two times under the graph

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
  const [view, setView] = useState<View>(() => {
    const saved = read<View>(VIEW_KEY, 'temperatures') === 'power' ? 'power' : 'temperatures'
    const other = saved === 'power' ? 'temperatures' : 'power'
    const some = (one: View) => VIEWS[one].some((sensor) => settings.shown.includes(sensor) || highest(rows, sensor))
    return !some(saved) && some(other) ? other : saved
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

  const now = Math.max(Date.now(), live?.at ?? 0)
  const slice = sliceTime(SLICES - 1, now) // the graph moves on every 5 minutes
  const lines = useMemo(
    () =>
      VIEWS[view].flatMap((sensor) => {
        const peak = highest(rows, sensor)
        return peak ? [{ sensor, peak, values: slices(rows, sensor, slice) }] : []
      }),
    [rows, view, slice],
  )
  const ticked = VIEWS[view].some((sensor) => settings.shown.includes(sensor))
  const text = (sensor: HistorySensor, n: number | null) => {
    if (n === null) return '—'
    if (!isHot(sensor)) return t('{n} W', { n: decimal(n, 0) })
    return settings.fahrenheit ? t('{n} °F', { n: decimal(fahrenheit(n), 0) }) : t('{n} °C', { n: decimal(n, 0) })
  }
  // From the rounded number: "75 °C" with the limit at 75 is orange, never white
  const heatClass = (sensor: HistorySensor, n: number | null) =>
    n === null || !settings.hot || !isHot(sensor) ? '' : HEAT_CLASS[nextHeat(0, Math.round(n), settings.limits[sensor])]
  const nowClass = (sensor: HistorySensor) => (settings.hot && isHot(sensor) ? HEAT_CLASS[heat[sensor] ?? 0] : '')

  return (
    <StripPopup anchor={anchor} x={x} y={y} className="hardware-graph" below onClose={onClose}>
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
              <th>{hover === null ? t('Now') : clockTime(sliceTime(hover, slice))}</th>
              <th />
              <th>{t('Peak')}</th>
              <th>{t('at|time')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(({ sensor, peak, values }) => {
              const value = hover !== null ? values[hover] : settings.shown.includes(sensor) ? (live?.[sensor] ?? null) : null
              return (
                <tr key={sensor}>
                  <td>
                    <i className={`key ${sensor}`} />
                    {name(sensor)}
                  </td>
                  <td className={hover !== null ? heatClass(sensor, value) : nowClass(sensor)}>{text(sensor, value)}</td>
                  <td className={heatClass(sensor, peak.value)}>{text(sensor, peak.value)}</td>
                  <td>{clockTime(peak.at)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <div className="strip-popup-view">
        <span>{t('Last 24 h')}</span>
        <FillSwitch
          className="strip-popup-switch"
          label={t('Shown')}
          value={view}
          onChange={choose}
          options={[
            { value: 'temperatures', label: t('Temperatures') },
            { value: 'power', label: t('Power') },
          ]}
        />
      </div>
      {lines.length > 0 ? (
        <Graph lines={lines} slice={slice} fahrenheit={settings.fahrenheit} power={view === 'power'} hover={hover} onHover={setHover} />
      ) : (
        <div className="strip-popup-empty">
          {ticked ? t('Nothing recorded yet') : (
            view === 'power' ? t('Nothing yet: tick a Power line in the widget’s menu, What to show.') : t('Nothing yet: tick a temperature in the widget’s menu, What to show.')
          )}
        </div>
      )}
    </StripPopup>
  )
}

const fahrenheit = (celsius: number) => (celsius * 9) / 5 + 32

interface Line {
  sensor: HistorySensor
  values: (number | null)[] // one per slice
}

// One line per reading, broken where nothing was recorded (PC asleep, module off)
function Graph({ lines, slice, fahrenheit: inF, power, hover, onHover }: { lines: Line[]; slice: number; fahrenheit: boolean; power: boolean; hover: number | null; onHover: (index: number | null) => void }) {
  const shown = (n: number) => (inF && !power ? fahrenheit(n) : n)
  const all = lines.flatMap(({ values }) => values.filter((n) => n !== null)).map(shown)
  const { low, high, step } = scale(all.length > 0 ? all : [0], power ? [20, 50, 100, 200] : [inF ? 40 : 20], power)
  const xOf = (index: number) => LEFT + (index / (SLICES - 1)) * (W - LEFT)
  const yOf = (n: number) => PAD + (1 - (shown(n) - low) / (high - low)) * (H - 2 * PAD)
  const levels = Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step)
  const levelY = (level: number) => PAD + (1 - (level - low) / (high - low)) * (H - 2 * PAD)

  // Times on round hours of the clock, those too close to an edge left out
  const from = sliceTime(0, slice)
  const times: { at: number; x: number }[] = []
  const hour = new Date(from)
  hour.setHours(Math.floor(hour.getHours() / HOURS) * HOURS, 0, 0, 0)
  for (; hour.getTime() <= slice; hour.setHours(hour.getHours() + HOURS)) {
    const x = LEFT + ((hour.getTime() - from) / (slice - from)) * (W - LEFT)
    if (x >= LEFT + 10 && x <= W - 14) times.push({ at: hour.getTime(), x })
  }

  // "h0": a slice alone between two holes still shows, as a dot (round ends)
  const path = (values: (number | null)[]) =>
    values.map((n, i) => (n === null ? '' : `${i > 0 && values[i - 1] !== null ? 'L' : 'M'}${xOf(i).toFixed(1)} ${yOf(n).toFixed(1)}h0`)).join('')

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - box.left) / box.width) * W
    const index = Math.round(((x - LEFT) / (W - LEFT)) * (SLICES - 1))
    onHover(Math.max(0, Math.min(SLICES - 1, index)))
  }

  return (
    <svg className="hardware-graph-plot" width={W} height={H + 18} viewBox={`0 0 ${W} ${H + 18}`} onMouseMove={onMove} onMouseLeave={() => onHover(null)}>
      {/* The whole of it follows the mouse, not only the lines */}
      <rect width={W} height={H + 18} fill="transparent" />
      {levels.map((level) => (
        <g key={level}>
          <line className="grid" x1={LEFT} x2={W} y1={levelY(level)} y2={levelY(level)} />
          <text x={LEFT - 6} y={levelY(level) + 4} textAnchor="end">
            {power ? decimal(level, 0) : `${decimal(level, 0)}°`}
          </text>
        </g>
      ))}
      {times.map(({ at, x }) => (
        <text key={at} x={x} y={H + 14} textAnchor="middle">
          {clockTime(at)}
        </text>
      ))}
      {lines.map(({ sensor, values }) => (
        <path key={sensor} className={`line ${sensor}`} d={path(values)} />
      ))}
      {hover !== null && (
        <>
          <line className="hover" x1={xOf(hover)} x2={xOf(hover)} y1={2} y2={H - 2} />
          {lines.map(({ sensor, values }) => {
            const n = values[hover]
            return n === null ? null : <circle key={sensor} className={`dot ${sensor}`} cx={xOf(hover)} cy={yOf(n)} r={4} />
          })}
        </>
      )}
    </svg>
  )
}
