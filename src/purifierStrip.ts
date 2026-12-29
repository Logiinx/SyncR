import { invoke } from './invoke'
import { listen } from '@tauri-apps/api/event'
import { PURIFIER_NAME, airLevelName, filterIsLow, getAirPurifier, problemText, subscribeAirPurifier, type PurifierLive } from './airPurifier'
import { decimal, percentText, subscribe as onLanguageChange, t } from './i18n'
import { getMouseBattery, subscribeMouseBattery } from './mouseBattery'
import { isPcApp } from './platform'
import { checkNow, getLive, send, subscribeLive, type PurifierCommand } from './purifierLive'
import type { QueueAction } from './purifierQueue'
import { queueAction } from './purifierQueueRun'
import { subscribeVesync, vesyncReady } from './vesync'

// The air purifier's taskbar strip (PC; drawn by air_purifier.rs): what it shows and its tooltip,
// sent whenever they change, from the main window's latest state (purifierLive.ts). Module off,
// signed out or Settings → Air purifier → In the taskbar off: no strip. Its right-click menu's choices and its remote's changes (PurifierRemote.tsx)
// come back here (widget_menu.rs).

// As air_purifier.rs reads it
interface Shown {
  text: string // the PM2.5 number, or "–"
  level: number | null // the purifier's ring: 1 very good … 4 poor (null: the taskbar's color)
  dim: boolean // half strength: off, or VeSync not answering
  asleep: boolean // the "Zz": VeSync not answering
  size: string // the mouse battery strip's size, so the two match
  tip: string
}

let sent: string | undefined // the last one sent (JSON), so only changes go
let failedEnds: ReturnType<typeof setTimeout> | undefined
// ms: how long the tooltip says a change was refused (the strip went back to how it was)
const FAILED_SHOWN = 2 * 60_000

// Main window only (main.tsx), once at start
export function startPurifierStrip() {
  if (!isPcApp()) return
  const update = () => {
    clearTimeout(failedEnds)
    const failed = getLive().failed
    const left = failed ? failed.at + FAILED_SHOWN - Date.now() : 0
    if (left > 0) failedEnds = setTimeout(update, left + 100) // the line goes
    const shown = active() && getAirPurifier().inTaskbar ? shownNow(getLive()) : null
    const json = JSON.stringify(shown)
    if (json === sent) return
    sent = json
    invoke('air_purifier_strip', { shown }).catch(console.error)
  }
  subscribeLive(update)
  subscribeAirPurifier(update)
  subscribeVesync(update)
  subscribeMouseBattery(update)
  onLanguageChange(update)
  update()
  // Its menu's "Turn off" / "Turn on", the remote's changes, its queues and its "check now" (it just opened);
  // other messages on this channel carry none of them
  void listen<{ power?: unknown; command?: PurifierCommand; check?: unknown; queue?: QueueAction } | null>('air-purifier-menu', (event) => {
    const { power, command, check, queue } = event.payload ?? {}
    if (typeof power === 'boolean') send({ kind: 'power', on: power })
    if (command && typeof command === 'object' && COMMANDS.includes(command.kind)) send(command)
    if (check === true) void checkNow()
    if (queue && typeof queue === 'object') queueAction(queue)
  })
}

const active = () => getAirPurifier().on && vesyncReady()
const COMMANDS: PurifierCommand['kind'][] = ['power', 'mode', 'level', 'preference', 'display', 'childLock', 'timer', 'resetFilter']

function shownNow(live: PurifierLive): Shown {
  const { status, problem } = live
  const on = status?.on ?? false
  const number = on && status?.pm25 != null ? decimal(status.pm25, 0) : '–' // i18n-ok
  return {
    text: number,
    level: on ? (status?.airLevel ?? null) : null,
    dim: (status !== null && !on) || problem !== null,
    asleep: problem !== null,
    size: getMouseBattery().size,
    tip: tipNow(live),
  }
}

// The strip's tooltip now, also the title bar button's (PurifierButton.tsx)
export const tipNow = ({ status, problem, failed }: PurifierLive) =>
  tipText(status, problem, failed && Date.now() - failed.at < FAILED_SHOWN ? failed.text : null)

// One line each: "Levoit Core 300S: Auto", "Air: Very good · PM2.5 8 µg/m³",
// "Filter: 87%" (", time to replace it" at the filter alert's level), then what went wrong when the last check failed, and a change VeSync just refused
function tipText(status: PurifierLive['status'], problem: PurifierLive['problem'], refused: string | null) {
  const name = PURIFIER_NAME
  const lines: string[] = []
  if (!status) lines.push(name, problem ? problemText(problem) : t('No reading yet'))
  else {
    const mode = !status.on
      ? t('Off|purifier')
      : status.mode === 'auto'
        ? t('Auto|purifier')
        : status.mode === 'sleep'
          ? t('Sleep|purifier')
          : t('Fan speed {n}', { n: decimal(status.level, 0) })
    lines.push(t('{name}: {state}', { name, state: mode }))
    if (status.on && status.pm25 !== null) {
      const level = airLevelName(status.airLevel)
      const value = `PM2.5 ${decimal(status.pm25, 0)} µg/m³` // i18n-ok
      lines.push(level ? `${t('Air: {level}', { level })} · ${value}` : value)
    }
    const filter = percentText(status.filter)
    lines.push(filterIsLow(status.filter) ? t('Filter: {percent} · time to replace it', { percent: filter }) : t('Filter: {percent}', { percent: filter }))
    if (problem) lines.push(problemText(problem))
  }
  if (refused) lines.push(t('Last change not made · {reason}', { reason: refused }))
  return lines.join('\n')
}

// The menu's "Air purifier settings…" (widget_menu.rs, "settings"): App opens Settings there
export function listenAirPurifierOpen(open: () => void) {
  if (!isPcApp()) return () => {}
  const stop = listen('air-purifier-open', open)
  return () => void stop.then((unlisten) => unlisten())
}
