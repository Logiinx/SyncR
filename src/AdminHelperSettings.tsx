import { SettingRow, type StateTone } from './SettingsCard'
import { t } from './i18n'
import { askAdmin, useAdminHelper, type HelperState } from './adminHelper'

// The admin helper in Settings (mockups .claude/mockups/admin-helper-place.html and
// admin-helper-state.html, A in both): its own group on the App page with its state in color, and
// the button that fixes it on the pages that need it

// The App page's group. Not shown where it can't be set up (no Ryzen, or no PawnIO)
export function AdminHelperGroup() {
  const { state, asking, failed } = useAdminHelper()
  if (!state || state === 'unsupported' || state === 'noPawnio') return null
  return (
    <>
      <h4 className="settings-card-sub">{t('Administrator rights')}</h4>
      <SettingRow
        label={t('Admin helper')}
        state={{ tone: helperTone(state, failed), text: failed ? t('Setup failed') : stateName(state) }}
        desc={failed ? t('Something went wrong. Try again.') : stateEffect(state)}
        about={helperAbout()}
      >
        {state === 'ok' ? (
          <button className="setting-button" disabled={asking} onClick={() => void askAdmin(false)}>
            {t('Remove')}
          </button>
        ) : (
          <HelperButton state={state} />
        )}
      </SettingRow>
    </>
  )
}

// The button the helper needs in that state, if any: blue, as there's something to do
export function HelperButton({ state }: { state: HelperState | null }) {
  const { asking } = useAdminHelper()
  const name = fixName(state)
  if (!name) return null
  return (
    <button className="setting-button primary" title={helperAbout()} disabled={asking} onClick={() => void askAdmin(true)}>
      {name}
    </button>
  )
}

export function fixName(state: HelperState | null) {
  if (state === 'noHelper') return t('Set up')
  if (state === 'notRunning') return t('Start')
  if (state === 'outdated') return t('Update')
  return null
}

// Window Layout's row, only while the helper needs something
export function AdminWindowsRow() {
  const { state, failed } = useAdminHelper()
  if (!fixName(state)) return null
  return (
    <SettingRow
      label={t('Administrator apps')}
      state={{ tone: helperTone(state, failed), text: failed ? t('Can’t be moved: setup failed.') : whyNot(state) }}
    >
      <HelperButton state={state} />
    </SettingRow>
  )
}

function whyNot(state: HelperState | null) {
  if (state === 'noHelper') return t('Can’t be moved without the admin helper.')
  if (state === 'notRunning') return t('Can’t be moved: helper stopped.')
  return t('Can’t be moved: the helper needs an update.')
}

function stateName(state: HelperState) {
  if (state === 'noHelper') return t('Not set up')
  if (state === 'notRunning') return t('Stopped')
  if (state === 'outdated') return t('Update needed')
  return t('Running')
}

// What the helper is for, or what doesn't work without it
function stateEffect(state: HelperState) {
  if (state === 'noHelper') return t('Needed for the CPU temperature and administrator apps.')
  if (state === 'notRunning') return t('CPU temperature and moving administrator apps don’t work.')
  if (state === 'outdated') return t('CPU temperature and moving administrator apps may not work until then.')
  return t('For the CPU temperature and administrator apps.')
}

// Green: fine · orange: needs you · red: the set-up failed · gray: never set up, or no PawnIO
export function helperTone(state: HelperState | null, failed: boolean): StateTone {
  if (failed) return 'bad'
  if (state === 'noHelper' || state === 'noPawnio') return 'off'
  return state === 'ok' ? 'ok' : 'warn'
}

const helperAbout = () =>
  t('Reading the CPU temperature and power (Hardware), and moving the windows of apps run as administrator (Window Layout), need admin rights, which SyncR doesn’t have. This small helper has them: it starts with Windows and does this only when SyncR asks.')
