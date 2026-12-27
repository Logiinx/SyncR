import { useEffect, useState } from 'react'
import { askAdmin, helperOutdated, useKnownAdminHelper } from './adminHelper'
import { useHardware } from './hardware'
import { t } from './i18n'
import { usePerformanceOverlay } from './performanceOverlay'
import { isPcApp } from './platform'
import { Shield } from 'lucide-react'
import UpdateChip, { DONE_MS, UpdateBox } from './UpdateChip'
import { useWindowLayout } from './windowLayout'

// After a SyncR update, the admin helper may need its own (one admin prompt): the same button in the
// title bar as SyncR's updates (UpdateChip.tsx), until it's done. Only when a module that is on
// needs it, with what's missing until then. Its box opens by itself once per version of SyncR.
const SEEN_KEY = 'syncr.helperUpdateSeen'

function HelperUpdateButton() {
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
  if (done) return <UpdateChip look="done" label={t('Up to date')} title={t('The admin helper is up to date.')} />
  if (state !== 'outdated') return null // removed in Settings

  const onUpdate = async () => {
    setWorking(true)
    await askAdmin(true)
    setWorking(false)
  }

  return (
    <UpdateChip
      look={working ? 'working' : failed ? 'failed' : 'ready'}
      label={working ? t('Updating…') : failed ? t('Update failed') : t('Update')}
      title={working ? t('Updating the admin helper…') : undefined}
      arrival={{ key: SEEN_KEY, version: __APP_VERSION__ }}
      box={(close) => (
        <UpdateBox
          icon={<Shield className="update-card-shield" size={28} strokeWidth={1.6} />}
          title={t('Admin helper')}
          text={working ? t('Updating…') : failed ? t('The update failed') : t('Needs an update too')}
          failed={!working && failed}
          button={working ? undefined : failed ? t('Try again') : t('Update now')}
          disabled={asking}
          note={t('Windows asks for permission once')}
          onClick={() => void onUpdate()}
          onClose={close}
        >
          <p>{t('Until then: {list}.', { list: missing.join(', ') })}</p>
        </UpdateBox>
      )}
    />
  )
}

// The modules that are on and use the helper, by their section in Settings (also for its button and
// shields there, AdminHelperButton.tsx)
export function useHelperUsers(): Record<string, boolean> {
  const overlay = usePerformanceOverlay()
  const hardware = useHardware()
  const layout = useWindowLayout()
  return {
    hardware: hardware.on && (hardware.shown.includes('cpuTemp') || hardware.shown.includes('cpuPower')),
    'performance-overlay': overlay.on,
    'window-layout': layout.on,
  }
}

// What doesn't work in them without it
function useMissing() {
  const users = useHelperUsers()
  const { shown } = useHardware()
  const missing: string[] = []
  if (users['performance-overlay']) missing.push(t('no frames per second'))
  if (users.hardware) missing.push(shown.includes('cpuTemp') ? t('no CPU temperature') : t('no CPU power'))
  if (users['window-layout']) missing.push(t('administrator apps aren’t moved'))
  return missing
}

export default HelperUpdateButton
