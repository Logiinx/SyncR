import { useState } from 'react'
import { createPortal } from 'react-dom'
import AddAppWindow from './AddAppWindow'
import { SettingRow } from './SettingsCard'
import { t } from './i18n'
import type { OpenApp } from './openApps'

// The last row of a list of apps in Settings: "Add app…" opens a window with the apps running now
// (AddAppWindow.tsx). read: asked again at each press.
export default function AddAppRow({ desc, about, disabled, read, onPick, onFile }: {
  desc: string
  about?: string
  disabled?: boolean
  read: () => Promise<OpenApp[]>
  onPick: (app: OpenApp) => void
  onFile: () => void
}) {
  const [adding, setAdding] = useState(false)
  return (
    <>
      <SettingRow label={t('Add an app')} desc={desc} about={about} off={disabled}>
        <button type="button" className="setting-button" disabled={disabled} onClick={() => setAdding(true)}>
          {t('Add app…')}
        </button>
      </SettingRow>
      {/* Out of Settings' page: its search hides what doesn't match, and its rows' looks don't apply */}
      {adding && createPortal(<AddAppWindow read={read} onPick={onPick} onFile={onFile} onClose={() => setAdding(false)} />, document.body)}
    </>
  )
}
