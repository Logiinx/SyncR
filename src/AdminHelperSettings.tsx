import type { ReactNode } from 'react'
import { SettingRow, type StateTone } from './SettingsCard'
import { t } from './i18n'
import { askAdmin, useAdminHelper, type HelperState } from './adminHelper'

// The admin helper in Settings: its own group on the App page with its state in color, and the same
// row at the top of the pages that need it, Hardware, Performance overlay and Window Layout (mockups
// .claude/mockups/admin-helper-place.html, admin-helper-state.html and admin-helper-pages.html, A in all)

// Can't be set up on this PC (no Ryzen, or no PawnIO), or not known yet: nothing about it
const hidden = (state: HelperState | null) => !state || state === 'unsupported' || state === 'noPawnio'

// The App page's group
export function AdminHelperGroup() {
  const { state, asking } = useAdminHelper()
  if (!state || hidden(state)) return null
  return (
    <>
      <h4 className="settings-card-sub admin-helper-title">{t('Administrator rights')}</h4>
      <HelperRow desc={stateEffect(state)}>
        <button className="setting-button" disabled={asking} onClick={() => void askAdmin(false)}>
          {t('Remove')}
        </button>
      </HelperRow>
    </>
  )
}

const PAGES = {
  hardware: { fine: () => t('For the CPU temperature and power.'), needed: () => t('Needed for the CPU temperature and power.') },
  overlay: { fine: () => t('To count a game’s frames.'), needed: () => t('Needed to count a game’s frames.') },
  windows: { fine: () => t('To move the windows of administrator apps.'), needed: () => t('Needed to move the windows of administrator apps.') },
}

// Under the switch of those pages: what it does for that page. All fine: "Show" goes to its group on
// the App page.
export function AdminHelperRow({ page, onShow }: { page: keyof typeof PAGES; onShow: () => void }) {
  const { state } = useAdminHelper()
  if (hidden(state)) return null
  return (
    <HelperRow desc={state === 'ok' ? PAGES[page].fine() : PAGES[page].needed()}>
      <button className="setting-button" title={t('Show it in Settings → App')} onClick={onShow}>
        {t('Show|place')}
      </button>
    </HelperRow>
  )
}

// children: its button when all is fine; else the one that fixes it, blue, as there's something to do
function HelperRow({ desc, children }: { desc: string; children: ReactNode }) {
  const { state, asking, failed } = useAdminHelper()
  if (!state) return null
  const fix = fixName(state)
  return (
    <SettingRow
      label={t('Admin helper')}
      state={{ tone: helperTone(state, failed), text: failed ? t('Setup failed') : stateName(state) }}
      desc={failed ? t('Something went wrong. Try again.') : desc}
      about={helperAbout()}
    >
      {fix ? (
        <button className="setting-button primary" title={helperAbout()} disabled={asking} onClick={() => void askAdmin(true)}>
          {fix}
        </button>
      ) : (
        children
      )}
    </SettingRow>
  )
}

function fixName(state: HelperState) {
  if (state === 'noHelper') return t('Set up')
  if (state === 'notRunning') return t('Start')
  if (state === 'outdated') return t('Update')
  return null
}

function stateName(state: HelperState) {
  if (state === 'noHelper') return t('Not set up')
  if (state === 'notRunning') return t('Stopped')
  if (state === 'outdated') return t('Update needed')
  return t('Running')
}

// What the helper is for, or what doesn't work without it
function stateEffect(state: HelperState) {
  if (state === 'noHelper') return t('Needed for the CPU temperature, game frames and administrator apps.')
  if (state === 'notRunning') return t('CPU temperature, game frames and moving administrator apps don’t work.')
  if (state === 'outdated') return t('CPU temperature, game frames and moving administrator apps may not work until then.')
  return t('For the CPU temperature, game frames and administrator apps.')
}

// Green: fine · orange: needs you · red: the set-up failed · gray: never set up, or no PawnIO
export function helperTone(state: HelperState | null, failed: boolean): StateTone {
  if (failed) return 'bad'
  if (state === 'noHelper' || state === 'noPawnio') return 'off'
  return state === 'ok' ? 'ok' : 'warn'
}

const helperAbout = () =>
  t('Reading the CPU temperature and power (Hardware monitor), counting a game’s frames (Performance overlay) and moving the windows of apps run as administrator (Window Layout) need admin rights, which SyncR doesn’t have. This small helper has them: it starts with Windows and does this only when SyncR asks.')
