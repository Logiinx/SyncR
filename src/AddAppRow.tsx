import { useState } from 'react'
import { createPortal } from 'react-dom'
import AddAppWindow from './AddAppWindow'
import { SettingRow } from './SettingsCard'
import { t } from './i18n'
import type { OpenApp } from './openApps'

// The last row of a list of apps in Settings: "Add app…" opens a window with the apps running now
// (AddAppWindow.tsx). read: asked again at each press. label, button, title, played: for a list of games.
export default function AddAppRow({ label = t('Add an app'), button = t('Add app…'), title, desc, about, disabled, played, read, onPick, onFile }: {
  label?: string
  button?: string
  title?: string // its window's
  desc: string
  about?: string
  disabled?: boolean
  played?: () => OpenApp[]
  read: () => Promise<OpenApp[]>
  onPick: (app: OpenApp) => void
  onFile: () => void
}) {
  const [adding, setAdding] = useState(false)
  return (
    <>
      <SettingRow label={label} desc={desc} about={about} off={disabled}>
        <button type="button" className="setting-button" disabled={disabled} onClick={() => setAdding(true)}>
          {button}
        </button>
      </SettingRow>
      {/* Out of Settings' page: its search hides what doesn't match, and its rows' looks don't apply */}
      {adding && createPortal(<AddAppWindow title={title} played={played?.()} read={read} onPick={onPick} onFile={onFile} onClose={() => setAdding(false)} />, document.body)}
    </>
  )
}
