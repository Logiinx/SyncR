import { useEffect, useState } from 'react'
import { Check, CircleArrowDown, TriangleAlert } from 'lucide-react'
import { askAdmin, helperOutdated, useKnownAdminHelper } from './adminHelper'
import { useHardware } from './hardware'
import { t } from './i18n'
import { usePerformanceOverlay } from './performanceOverlay'
import { isPcApp } from './platform'
import { richText } from './richText'
import Spinner from './Spinner'
import { useWindowLayout } from './windowLayout'

const DONE_MS = 5000 // like the "SyncR is up to date" line (UpdateBanner)

// After a SyncR update, the admin helper may need its own (one admin prompt): the same slim bar as
// UpdateBanner's, until it's done (user, 2026-12-25, mockup .claude/mockups/admin-helper-update.html, A).
// Only when a module that is on needs it, with what's missing until then.
function HelperBanner() {
  const [needed, setNeeded] = useState(false)
  const [working, setWorking] = useState(false) // its own button was pressed
  const { state, asking, failed } = useKnownAdminHelper()
  const missing = useMissing()

  useEffect(() => {
    if (isPcApp()) void helperOutdated().then((outdated) => outdated && setNeeded(true))
  }, [])

  // Updated, here or in Settings
  const done = needed && state === 'ok'
  useEffect(() => {
    if (!done) return
    const timer = window.setTimeout(() => setNeeded(false), DONE_MS)
    return () => window.clearTimeout(timer)
  }, [done])

  if (!needed || !missing.length) return null
  if (done) {
    return (
      <div className="update-notice">
        <Check size={13} className="update-notice-ok" />
        {t('The admin helper is up to date.')}
      </div>
    )
  }
  if (state !== 'outdated') return null // removed in Settings

  const onUpdate = async () => {
    setWorking(true)
    await askAdmin(true)
    setWorking(false)
  }

  return (
    <div className={failed ? 'update-banner failed' : 'update-banner'}>
      {working ? <Spinner /> : failed ? <TriangleAlert size={16} className="update-icon" /> : <CircleArrowDown size={16} className="update-icon" />}
      <span className="update-text">
        {working ? (
          t('Updating the admin helper…')
        ) : failed ? (
          t('The admin helper’s update failed.')
        ) : (
          <>
            {richText(t('**The admin helper** needs an update too.'))}{' '}
            <span className="update-dim">{t('Until then: {list}.', { list: missing.join(', ') })}</span>
          </>
        )}
      </span>
      {!working && (
        <button className="update-button" disabled={asking} onClick={() => void onUpdate()}>
          {failed ? t('Try again') : t('Update')}
        </button>
      )}
    </div>
  )
}

// What doesn't work without the helper, among the modules that are on
function useMissing() {
  const overlay = usePerformanceOverlay()
  const hardware = useHardware()
  const layout = useWindowLayout()
  const missing: string[] = []
  if (overlay.on) missing.push(t('no frames per second'))
  if (hardware.on && hardware.shown.includes('cpuTemp')) missing.push(t('no CPU temperature'))
  else if (hardware.on && hardware.shown.includes('cpuPower')) missing.push(t('no CPU power'))
  if (layout.on) missing.push(t('administrator apps aren’t moved'))
  return missing
}

export default HelperBanner
