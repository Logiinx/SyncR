import { SettingRow } from './SettingsCard'
import { t } from './i18n'
import { askAdmin, useAdminHelper, type HelperState } from './adminHelper'

// The admin helper in Settings (mockup .claude/mockups/admin-helper-place.html, option A): its own
// group on the App page, and the button that fixes it on the pages that need it

// The App page's group. Not shown where it can't be set up (no Ryzen, or no PawnIO)
export function AdminHelperGroup() {
  const { state, asking, failed } = useAdminHelper()
  if (!state || state === 'unsupported' || state === 'noPawnio') return null
  return (
    <>
      <h4 className="settings-card-sub">{t('Admin helper')}</h4>
      <SettingRow
        label={failed ? t('Setup failed') : stateName(state)}
        desc={t('For the CPU temperature and administrator windows.')}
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

// The button the helper needs in that state, if any
export function HelperButton({ state }: { state: HelperState | null }) {
  const { asking } = useAdminHelper()
  const name = fixName(state)
  if (!name) return null
  return (
    <button className="setting-button" title={helperAbout()} disabled={asking} onClick={() => void askAdmin(true)}>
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
    <SettingRow label={t('Administrator apps')} desc={failed ? t('Can’t be moved: setup failed.') : whyNot(state)}>
      <HelperButton state={state} />
    </SettingRow>
  )
}

function whyNot(state: HelperState | null) {
  if (state === 'noHelper') return t('Can’t be moved without the admin helper.')
  if (state === 'notRunning') return t('Can’t be moved: helper stopped.')
  return t('Can’t be moved: helper out of date.')
}

function stateName(state: HelperState) {
  if (state === 'noHelper') return t('Not set up')
  if (state === 'notRunning') return t('Stopped')
  if (state === 'outdated') return t('Out of date')
  return t('Running')
}

const helperAbout = () =>
  t('Reading the CPU temperature and power (Hardware), and moving the windows of apps run as administrator (Window Layout), need admin rights, which SyncR doesn’t have. This small helper has them: it starts with Windows and does this only when SyncR asks.')
