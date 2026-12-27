import { useEffect, useState } from 'react'
import { askAdmin, helperOutdated, useKnownAdminHelper } from './adminHelper'
import { useHardware } from './hardware'
import { t } from './i18n'
import { usePerformanceOverlay } from './performanceOverlay'
import { isPcApp } from './platform'
import UpdateChip, { DONE_MS, UpdateBox } from './UpdateChip'
import { useWindowLayout } from './windowLayout'

// After a SyncR update, the admin helper may need its own (one admin prompt): the same button in the
// title bar as SyncR's updates (UpdateChip.tsx), until it's done. Only when a module that is on
// needs it, with what's missing until then.
function HelperUpdateButton() {
  const [needed, setNeeded] = useState(false)
  const [working, setWorking] = useState(false) // its own button was pressed
  const { state, asking, failed } = useKnownAdminHelper()
  const missing = useHelperMissing()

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
  if (working) return <UpdateChip look="working" label={t('Updating…')} title={t('Updating the admin helper…')} />

  const onUpdate = async () => {
    setWorking(true)
    await askAdmin(true)
    setWorking(false)
  }

  return (
    <UpdateChip
      look={failed ? 'failed' : 'ready'}
      label={failed ? t('Update failed') : t('Update')}
      box={() => (
        <UpdateBox
          title={failed ? t('The admin helper’s update failed') : t('Admin helper update')}
          text={t('Until then: {list}.', { list: missing.join(', ') })}
          button={failed ? t('Try again') : t('Update now')}
          disabled={asking}
          onClick={() => void onUpdate()}
        />
      )}
    />
  )
}

// What doesn't work without the helper, among the modules that are on (also: whether its button in
// Settings turns blue, AdminHelperButton.tsx)
export function useHelperMissing() {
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

export default HelperUpdateButton
