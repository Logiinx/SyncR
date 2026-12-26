import { Children, isValidElement, useState } from 'react'
import InfoTip from './InfoTip'
import Spinner from './Spinner'
import { t } from './i18n'

// The pieces of Settings

// The color of a state: works · needs you · failed · not used
export type StateTone = 'ok' | 'warn' | 'bad' | 'off'

// Shared by all devices (synced through Dropbox); everything else is for this device only
export function Synced() {
  return <span className="tag-dim">{t('synced')}</span>
}

// One setting: its name (and a dim detail) on the left, its control on the right. `synced`: the
// "synced" tag after the name. `about`: a longer explanation, in an ⓘ after the name (never a
// hover-only title), labelled "About “name”", only for extra details. `desc`: what it does, a short
// dim line always shown under the name (user, 2026-12-11), so it reads at a glance. `status`: a button's connection state, a line under the name; while shown, it replaces `desc`.
// `state`: how the thing is right now, a colored dot and words between the name and `desc`.
// `sub`: needs the setting above it, so indented under it with a thin line (user, 2026-12-09); `off`:
// that setting is off, so its name is grayed too (its control gets `disabled` itself).
// `draws`: what its group's drawing shows while this row is in use (DrawnGroup, SettingsDrawings.tsx).
export function SettingRow({ label, synced, value, desc, about, className, status, state, sub, off, draws, children }: {
  label: React.ReactNode
  synced?: boolean
  value?: React.ReactNode
  desc?: React.ReactNode
  about?: React.ReactNode
  className?: string
  status?: { ok: boolean; text: string; busy?: boolean } | null
  state?: { tone: StateTone; text: string }
  sub?: boolean
  off?: boolean
  draws?: string
  children: React.ReactNode
}) {
  return (
    <div className={`settings-row${sub ? ' settings-row-sub' : ''}${off ? ' settings-row-off' : ''}${className ? ` ${className}` : ''}`} data-draws={draws} onClick={flipFromRow}>
      <span className="settings-row-label">
        {label}
        {synced && <> <Synced /></>}
        {about && <InfoTip label={aboutLabel(label)}>{about}</InfoTip>}
        {value && <span className="setting-value"> {value}</span>}
        {state && <span className={`settings-row-state tone-${state.tone}`}>{state.text}</span>}
        {desc && !status?.text && <span className="settings-row-desc">{desc}</span>}
        {status?.text && <RowStatus {...status} under="name" />}
      </span>
      <span className="settings-row-control">{children}</span>
    </div>
  )
}

// An ⓘ's label (screen readers): "About “Text size”", the same for every setting and heading
export function aboutLabel(name: React.ReactNode) {
  return typeof name === 'string' ? t('About “{name}”', { name }) : t('About this setting')
}

// A row with one switch: a click anywhere on it flips the switch (user, 2026-11-23). Not on the
// row's other controls (a button, a link, the ⓘ, a status line), nor on what only belongs to the
// row in React (the ⓘ's tip is drawn elsewhere on the page), nor while text is selected. A grayed
// switch ignores the click by itself.
function flipFromRow(event: React.MouseEvent<HTMLDivElement>) {
  const row = event.currentTarget
  const target = event.target as Element
  if (!row.contains(target)) return
  if (target.closest('input, button, select, textarea, a, label, .info-tip, .settings-row-status')) return
  if (!window.getSelection()?.isCollapsed) return
  const switches = row.querySelectorAll<HTMLInputElement>('.settings-row-control > input[type="checkbox"]')
  if (switches.length === 1) switches[0].click()
}

// A module's on/off switch, the first row of its section (Mail, Video, Games, Hardware). What
// follows it sits in a `settings-part` fieldset, grayed while off. Search shows it with any of the
// module's results (SettingsSearch.tsx).
export function ModuleSwitch({ name, desc, about, on, onChange }: {
  name: string
  desc: string
  about?: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <SettingRow className="module-switch" label={name} desc={desc} about={about}>
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </SettingRow>
  )
}

// A page in two columns when the window is wide (user, 2026-12-27, mockup settings-wider.html B): put
// `<Column />` before what starts the left one, then the right one. What comes before the first stays
// above both. A smaller window: one under the other. Fixed halves, so nothing changes side when a
// list opens. Nothing on one side (not on this device): one column.
export const Column = () => null

export function Columns({ children }: { children: React.ReactNode }) {
  const all = Children.toArray(children)
  const [left, right] = all.flatMap((child, i) => (isValidElement(child) && child.type === Column ? [i] : []))
  if (right === undefined || right === left + 1 || right === all.length - 1) return children
  return (
    <>
      {all.slice(0, left)}
      <div className="settings-columns">
        <div>{all.slice(left + 1, right)}</div>
        <div>{all.slice(right + 1)}</div>
      </div>
    </>
  )
}

// A module's settings under its switch, grayed while it's off
export function SettingsPart({ disabled, children }: { disabled: boolean; children: React.ReactNode }) {
  return (
    <fieldset className="settings-part" disabled={disabled}>
      <Columns>{children}</Columns>
    </fieldset>
  )
}

// A connection's check (the proxy, Steam, Google Calendar, Gmail): dim, green when it works.
// `under`: a field (its own line under the row, lined up with the field), or the name (inside the
// row, for a button: SettingRow's `status`). One line, cut with …; the whole text on hover, or a
// tap shows it in full (a long error on the phone).
export function RowStatus({ ok, text, busy, under = 'field' }: {
  ok: boolean
  text: string
  busy?: boolean
  under?: 'field' | 'name'
}) {
  const [full, setFull] = useState(false)
  const Tag = under === 'name' ? 'span' : 'p' // inside the name's <span>, a <p> isn't allowed
  return (
    <Tag
      className={`settings-row-status under-${under}${ok ? ' ok' : ''}${full ? ' full' : ''}`}
      title={text}
      onClick={() => setFull(!full)}
    >
      {busy && <Spinner size={12} />}
      {text}
    </Tag>
  )
}

// A slider with a ruler under it: one tick per value you can pick, a longer one at the
// default value. The handle is a vertical bar.
type RulerSliderProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  min: number
  max: number
  step: number
  value: number
  mark: number
}

export function RulerSlider({ min, max, step, value, mark, ...input }: RulerSliderProps) {
  const ticks: number[] = []
  for (let v = min; v <= max; v += step) ticks.push(v)
  const fill = `${((value - min) / (max - min)) * 100}%`
  return (
    <div className="ruler" style={{ '--fill': fill } as React.CSSProperties}>
      <input type="range" min={min} max={max} step={step} value={value} {...input} />
      <div className="ruler-ticks" aria-hidden="true">
        {ticks.map((v) => (
          <span key={v} className={v === mark ? 'major' : undefined} />
        ))}
      </div>
    </div>
  )
}
