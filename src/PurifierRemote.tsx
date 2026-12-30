import { useEffect, useState, type ReactNode } from 'react'
import { ChevronRight, Fan, Power, Settings } from 'lucide-react'
import { PURIFIER_NAME, airLevelName, durationText, filterIsLow, problemText, useSavedLive, type PurifierLive } from './airPurifier'
import { ageText, clockTime } from './dates'
import { capitalize, decimal, lowerFirst, percentText, t } from './i18n'
import Spinner from './Spinner'
import StripPopup, { type Anchor } from './StripPopup'
import { FillSwitch } from './tabLines'
import type { PurifierCommand } from './purifierLive'
import { mayRun, useQueues, type QueueAction } from './purifierQueue'
import { QueueRunning, QueueViews } from './PurifierQueues'
import type { PurifierStatus } from './vesync'

// The air purifier's remote (PC; mockup .claude/mockups/air-purifier.html, section 3): opened by a
// left click on its taskbar strip, in the widget menu's window (widgetMenu.tsx), just above the
// strip (StripPopup). Name, ⚙ (Settings → Air purifier) and the power button; the air quality in
// a ring colored like the purifier's; mode, then the auto preference (Auto) or the fan speed
// (Manual, Sleep); timer, or the running queue; "Queue ›" (mockup purifier-queue-place.html, B),
// display and child lock; the filter with its Reset, and when it was read.
// Off: everything stays, grayed; picking a mode, a speed or a timer turns it on (purifierLive.ts).
// It shows the main window's latest state (localStorage) and sends its changes there (they show
// at once, through the same state); opening it asks the main window to check right away.
// Its content (PurifierPanel) is also the phone's Air purifier page (PurifierView.tsx).

const MINUTE = 60
const HOUR = 3600
// Seconds; 0: no timer. Shown as bare numbers, "min" / "h" under each group (TimerUnits).
export const TIMERS = [0, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 4 * HOUR]
const FAILED_SHOWN = 2 * 60_000 // ms: as long as the strip's tooltip says it (purifierStrip.ts)

interface Props {
  anchor: Anchor | null
  x: number
  y: number
  send: (action: 'choice' | 'settings', choice?: unknown) => Promise<void>
  onSettings: () => void
  onClose: () => void
}

export default function PurifierRemote({ anchor, x, y, send, onSettings, onClose }: Props) {
  const live = useSavedLive()

  // Read right away (the main window)
  useEffect(() => {
    void send('choice', { check: true })
  }, [send])

  return (
    <StripPopup anchor={anchor} x={x} y={y} className={purifierClass(live)} onClose={onClose}>
      <PurifierPanel live={live} change={(command) => void send('choice', { command })} queue={(queue) => void send('choice', { queue })} onSettings={onSettings} />
    </StripPopup>
  )
}

// The remote's classes: grayed while the purifier is off
export const purifierClass = (live: PurifierLive) => `purifier-remote${live.status && !live.status.on ? ' off' : ''}`

interface PanelProps {
  live: PurifierLive
  change: (command: PurifierCommand) => void
  queue?: (action: QueueAction) => void // the queues; the phone: only with a PC paired, which runs them
  blocked?: string // the phone: why its PC can't take one now
  onSettings: () => void
}

// The remote's content: head, air, controls, filter line; or the queues in their place (PurifierQueues.tsx)
export function PurifierPanel({ live, change, queue, blocked = '', onSettings }: PanelProps) {
  const [inQueues, setInQueues] = useState(false)
  const { run } = useQueues()
  const [now, setNow] = useState(Date.now)
  const [confirmReset, setConfirmReset] = useState(false)

  // "Updated …" and the timer's time left follow the clock
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(tick)
  }, [])

  const status = live.status
  const age = (live.at && ageText(live.at)) || capitalize(t('just now'))
  const refused = live.failed && now - live.failed.at < FAILED_SHOWN ? live.failed.text : null

  if (queue && inQueues) return <QueueViews act={queue} blocked={blocked} onBack={() => setInQueues(false)} />
  return (
    <>
      <div className="strip-popup-head">
        <Fan size={16} />
        <span>{PURIFIER_NAME}</span>
        <button className="icon-button" title={t('Air purifier settings')} onClick={onSettings}>
          <Settings size={15} />
        </button>
        {status && (
          <button
            className={`purifier-power${status.on ? ' on' : ''}`}
            title={status.on ? t('Turn off|purifier') : t('Turn on|purifier')}
            onClick={() => change({ kind: 'power', on: !status.on })}
          >
            <Power size={16} />
          </button>
        )}
      </div>
      {!status ? (
        <NoReading
          text={live.problem ? problemText(live.problem) : live.checking ? t('Checking…') : t('No reading yet')}
          problem={!!live.problem}
          signedOut={live.problem === 'signed-out'}
          onSettings={onSettings}
        />
      ) : (
        <>
          <Air status={status} />
          {live.problem && <p className="purifier-remote-problem">{problemText(live.problem)}</p>}
          {refused && <p className="purifier-remote-problem">{t('Last change not made · {reason}', { reason: refused })}</p>}
          <Controls
            status={status}
            timerLeft={timerLeft(status, now)}
            change={change}
            run={queue && run && (!blocked || mayRun(run, status, now)) ? <QueueRunning run={run} now={now} said={!!live.problem} blocked={blocked} onCancel={() => queue({ do: 'cancel' })} /> : null}
            onQueues={queue && (() => setInQueues(true))}
          />
          {confirmReset ? (
            <div className="purifier-remote-foot">
              <span>{t('Reset the filter to {percent}?', { percent: percentText(100) })}</span>
              <span className="purifier-remote-links">
                <button
                  className="text-link"
                  onClick={() => {
                    setConfirmReset(false)
                    change({ kind: 'resetFilter' })
                  }}
                >
                  {t('Reset|filter')}
                </button>
                <button className="text-link" onClick={() => setConfirmReset(false)}>
                  {t('Cancel')}
                </button>
              </span>
            </div>
          ) : (
            <div className="purifier-remote-foot">
              <span className={`purifier-remote-filter${filterIsLow(status.filter) ? ' low' : ''}`}>
                {t('Filter {percent}', { percent: percentText(status.filter) })}
                <span className="purifier-remote-bar">
                  <i style={{ width: `${Math.max(0, Math.min(100, status.filter))}%` }} />
                </span>
                <button className="text-link" title={t('After putting in a new filter')} onClick={() => setConfirmReset(true)}>
                  {t('Reset|filter')}
                </button>
              </span>
              {/* Only the age: "Updated …" doesn't fit beside the filter in French */}
              <span className="purifier-remote-age" title={t('Updated {when}', { when: lowerFirst(age) })}>
                {live.checking && <Spinner size={12} />}
                {live.checking ? t('Checking…') : age}
              </span>
            </div>
          )}
        </>
      )}
    </>
  )
}

// Never read yet: why (or that it's reading), and a way to sign in again when VeSync signed out
function NoReading({ text, problem, signedOut, onSettings }: { text: string; problem: boolean; signedOut: boolean; onSettings: () => void }) {
  return (
    <div className="purifier-remote-empty">
      <p className={problem ? 'purifier-remote-problem' : undefined}>{text}</p>
      {signedOut && (
        <button className="setting-button" onClick={onSettings}>
          {t('Sign in…')}
        </button>
      )}
    </div>
  )
}

// The ring with the PM2.5 number, colored like the purifier's; off: the last reading, gray
function Air({ status }: { status: PurifierStatus }) {
  const value = status.pm25 === null ? '–' : decimal(status.pm25, 0) // i18n-ok
  const level = status.on ? status.airLevel : null
  return (
    <div className={`purifier-remote-air${level ? ` level-${level}` : ''}`}>
      <span className="purifier-ring">{value}</span>
      <span>
        <b>{status.on ? airLevelName(status.airLevel) || t('Air quality') : t('Off|purifier')}</b>
        <small>
          {status.pm25 === null
            ? t('No air reading yet')
            : status.on
              ? `PM2.5 · ${value} µg/m³` // i18n-ok
              : t('Last reading · {value} µg/m³', { value })}
        </small>
      </span>
    </div>
  )
}

interface ControlsProps {
  status: PurifierStatus
  timerLeft: number | null
  change: (command: PurifierCommand) => void
  run: ReactNode // the running queue, in the timer's place
  onQueues?: () => void
}

function Controls({ status, timerLeft, change, run, onQueues }: ControlsProps) {
  return (
    <>
      <div className="purifier-remote-label">{t('Mode')}</div>
      <FillSwitch
        className="purifier-remote-switch"
        label={t('Mode')}
        value={status.mode}
        onChange={(mode) => (mode !== status.mode || !status.on) && change({ kind: 'mode', mode })}
        options={[
          { value: 'auto', label: t('Auto|purifier') },
          { value: 'manual', label: t('Manual|purifier') },
          { value: 'sleep', label: t('Sleep|purifier') },
        ]}
      />
      {status.mode === 'auto' ? (
        <>
          <div className="purifier-remote-label">{t('Auto preference')}</div>
          <FillSwitch
            className="purifier-remote-switch"
            label={t('Auto preference')}
            value={status.preference ?? ''}
            onChange={(preference) => preference && preference !== status.preference && change({ kind: 'preference', preference })}
            options={[
              { value: 'default', label: t('Default|preference') },
              { value: 'efficient', label: t('Efficient|preference') },
              { value: 'quiet', label: t('Quiet|preference') },
            ]}
          />
        </>
      ) : (
        <>
          <div className="purifier-remote-label">{t('Fan speed')}</div>
          <FillSwitch
            className="purifier-remote-switch"
            label={t('Fan speed')}
            value={status.mode === 'manual' ? status.level : 0}
            onChange={(level) => (level !== status.level || status.mode !== 'manual' || !status.on) && change({ kind: 'level', level })}
            options={[1, 2, 3].map((level) => ({ value: level, label: decimal(level, 0) }))}
          />
        </>
      )}
      {run || (
        <>
          <div className="purifier-remote-label">
            {status.timer && timerLeft
              ? t('Timer · off at {end} · {time} left', { end: clockTime(status.timer.since + status.timer.remain * 1000), time: durationText(timerLeft) })
              : t('Timer')}
          </div>
          <FillSwitch
            className="purifier-remote-switch purifier-remote-timer"
            label={t('Timer')}
            value={status.timer && status.on ? status.timer.total : 0}
            onChange={(seconds) => change({ kind: 'timer', seconds })}
            options={TIMERS.map((seconds) => ({
              value: seconds,
              label: !seconds ? t('Off|timer') : decimal(seconds < HOUR ? seconds / MINUTE : seconds / HOUR, 0),
              title: seconds ? durationText(seconds) : undefined,
            }))}
          />
          {/* Columns as the buttons above: Off, three in minutes, a wider gap, three in hours */}
          <div className="purifier-timer-units" aria-hidden>
            <span>{t('min|timer unit')}</span>
            <span>{t('h|timer unit')}</span>
          </div>
        </>
      )}
      <div className="purifier-remote-toggles">
        {!run && onQueues && (
          <button className="purifier-remote-queue" onClick={onQueues}>
            <span>{t('Queue|purifier')}</span>
            <ChevronRight size={16} />
          </button>
        )}
        <label>
          <span>{t('Display')}</span>
          <input type="checkbox" checked={status.display} onChange={(e) => change({ kind: 'display', on: e.target.checked })} />
        </label>
        <label>
          <span>{t('Child lock')}</span>
          <input type="checkbox" checked={status.childLock} onChange={(e) => change({ kind: 'childLock', on: e.target.checked })} />
        </label>
      </div>
    </>
  )
}

// Seconds the timer has left now: VeSync's count when it was read (or the one just set), minus the time since
function timerLeft(status: PurifierStatus, now: number) {
  if (!status.on || !status.timer) return null
  return Math.max(0, status.timer.remain - Math.max(0, now - status.timer.since) / 1000)
}
