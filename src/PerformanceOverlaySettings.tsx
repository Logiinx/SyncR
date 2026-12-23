import { useAdminHelper } from './adminHelper'
import { AdminHelperRow } from './AdminHelperSettings'
import { ModuleSwitch } from './SettingsCard'
import { t } from './i18n'
import { togglePerformanceOverlay, usePerformanceOverlay } from './performanceOverlay'

// Settings → Performance overlay (PC): on or off, and the admin helper it needs (performanceOverlay.ts)
export default function PerformanceOverlaySection({ onShowHelper }: { onShowHelper: () => void }) {
  const { on } = usePerformanceOverlay()
  const { state } = useAdminHelper()
  // The helper can't be set up here, and its row is hidden then: said under the switch
  const impossible = state === 'unsupported' || state === 'noPawnio'

  return (
    <>
      <ModuleSwitch
        name={t('Performance overlay')}
        desc={impossible ? t('Needs the admin helper, which can’t run on this PC.') : t('Frames per second, over your full screen games.')}
        about={t('Two numbers when a game generates frames (DLSS and others): all of them, then the real ones. It can’t show over a game in exclusive full screen: choose borderless in the game’s settings.')}
        on={on}
        onChange={togglePerformanceOverlay}
      />
      <fieldset className="settings-part" disabled={!on}>
        <AdminHelperRow page="overlay" onShow={onShowHelper} />
      </fieldset>
    </>
  )
}
