import { useRef, useState } from 'react'
import { Cpu, Gauge, Shield, TriangleAlert } from 'lucide-react'
import { askAdmin, useAdminHelper, type HelperState } from './adminHelper'
import { useHelperUsers } from './HelperUpdateButton'
import { t } from './i18n'
import { HoverTip } from './InfoTip'
import type { StateTone } from './SettingsCard'
import { ScreenWindowsIcon } from './settingsIcons'
import { DropBox, boxPlace, type BoxPlace } from './UpdateChip'

// The admin helper in Settings (PC): one button in the top bar, left of the search box, on every page
// (user, 2026-12-27, mockup .claude/mockups/admin-helper-top-bar.html, A). Quiet while all is fine
// or nothing that is on needs it; else blue, saying what to do. A click drops its box: its state,
// what it's for, and the button that fixes or removes it. Hidden where it can't be set up (no Ryzen,
// or no PawnIO).
function AdminHelperButton() {
  const { state, asking, failed } = useAdminHelper()
  const needed = Object.values(useHelperUsers()).includes(true)
  const button = useRef<HTMLButtonElement>(null)
  const [place, setPlace] = useState<BoxPlace | null>(null)
  if (!state || hidden(state)) return null

  // Settings keeps the focus, so Escape closes it next
  const close = () => {
    setPlace(null)
    button.current?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true })
  }
  const fix = fixName(state)
  const look = failed ? ' failed' : fix && needed ? ' ready' : ''
  const label = failed ? t('Setup failed') : look ? toDo(state) : t('Admin helper')
  return (
    <>
      <button
        ref={button}
        className={`update-chip helper-chip${look}`}
        aria-label={look ? label : `${label}: ${stateName(state)}`}
        aria-expanded={!!place}
        onClick={() => (place ? close() : button.current && setPlace(boxPlace(button.current)))}
      >
        {failed ? <TriangleAlert size={15} /> : <Shield size={15} />}
        <span>{label}</span>
        {!look && <i className={`helper-dot tone-${state === 'ok' ? 'ok' : 'off'}`} />}
      </button>
      {place && (
        <DropBox place={place} onClose={close}>
          <div className="helper-box-title">
            <b>{t('Admin helper')}</b>
            <span className={`tone-${helperTone(state, failed)}`}>
              <i className="helper-dot" />
              {failed ? t('Setup failed') : stateName(state)}
            </span>
          </div>
          <p>{failed ? t('Something went wrong. Try again.') : about(state)}</p>
          <ul className="helper-uses">
            <li>
              <Cpu size={15} />
              <span>{t('Hardware monitor')}</span>
              <small>{t('CPU temperature and power')}</small>
            </li>
            <li>
              <Gauge size={15} />
              <span>{t('Performance overlay')}</span>
              <small>{t('A game’s frames')}</small>
            </li>
            <li>
              <ScreenWindowsIcon size={15} />
              <span>{t('Window Layout')}</span>
              <small>{t('Windows of administrator apps')}</small>
            </li>
          </ul>
          <div className="update-box-buttons">
            <button className={`setting-button${fix ? ' primary' : ''}`} disabled={asking} onClick={() => void askAdmin(!!fix)}>
              {fix ?? t('Remove')}
            </button>
          </div>
        </DropBox>
      )}
    </>
  )
}

const hidden = (state: HelperState) => state === 'unsupported' || state === 'noPawnio'

// The small shield next to what needs the helper: a setting's or a module's name (user, 2026-12-27,
// mockup .claude/mockups/admin-helper-marks.html, C). Gray, orange while the module is on and the
// helper doesn't work. Hovering it says why.
export function HelperMark({ on, tip }: { on: boolean; tip?: string }) {
  const { state, failed } = useAdminHelper()
  if (!state || hidden(state)) return null
  const broken = on && state !== 'ok'
  return (
    <HoverTip
      className={`helper-mark${broken ? ' broken' : ''}`}
      tip={() => (
        <>
          {tip ?? t('Needs the admin helper')}
          {state !== 'ok' && <span className="helper-mark-state">{failed ? t('Setup failed') : stateName(state)}</span>}
        </>
      )}
    >
      <Shield size={13} role="img" aria-label={t('Needs the admin helper')} />
    </HoverTip>
  )
}

// In the list of sections: only while it's orange
export function HelperListMark({ section }: { section: string }) {
  const { state } = useAdminHelper()
  const on = useHelperUsers()[section]
  return on && state !== 'ok' ? <HelperMark on /> : null
}

function fixName(state: HelperState) {
  if (state === 'noHelper') return t('Set up')
  if (state === 'notRunning') return t('Start')
  if (state === 'outdated') return t('Update')
  return null
}

function toDo(state: HelperState) {
  if (state === 'noHelper') return t('Set up admin helper')
  if (state === 'notRunning') return t('Start admin helper')
  return t('Update admin helper')
}

function stateName(state: HelperState) {
  if (state === 'noHelper') return t('Not set up')
  if (state === 'notRunning') return t('Stopped')
  if (state === 'outdated') return t('Update needed')
  return t('Running')
}

// Before the list of what uses it
function about(state: HelperState) {
  if (state === 'noHelper') return t('A small program with the administrator rights SyncR doesn’t have. It starts with Windows and works only when SyncR asks. Needed for:')
  if (state === 'notRunning') return t('Until it starts again, these don’t work:')
  if (state === 'outdated') return t('Until it’s updated, these may not work:')
  return t('It has the administrator rights SyncR doesn’t have, for:')
}

// Green: fine · orange: needs you · red: the set-up failed · gray: never set up, or no PawnIO
export function helperTone(state: HelperState | null, failed: boolean): StateTone {
  if (failed) return 'bad'
  if (state === 'noHelper' || state === 'noPawnio') return 'off'
  return state === 'ok' ? 'ok' : 'warn'
}

export default AdminHelperButton
