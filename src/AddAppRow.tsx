import { useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { ICON_SIZES } from './appIcons'
import { AppIcon } from './AppRuleLine'
import ContextMenu, { type MenuItem } from './ContextMenu'
import { SettingRow } from './SettingsCard'
import { t } from './i18n'
import type { OpenApp } from './openApps'

// The last row of a list of apps in Settings: "Add app…" opens a menu of the apps open now, each
// with its icon. read: asked again at each press. onFile: also a line to choose a program's file.
export default function AddAppRow({ desc, about, disabled, read, onPick, onFile }: {
  desc: string
  about?: string
  disabled?: boolean
  read: () => Promise<OpenApp[]>
  onPick: (app: OpenApp) => void
  onFile?: () => void
}) {
  const [menu, setMenu] = useState<{ apps: OpenApp[]; x: number; y: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  async function open() {
    const apps = await read().catch(console.error)
    const box = button.current?.getBoundingClientRect() // none: Settings was closed meanwhile
    if (apps && box) setMenu({ apps, x: box.right, y: box.bottom + 4 })
  }
  const items: MenuItem[] = menu?.apps.length
    ? menu.apps.map((app) => ({ label: app.name, hint: app.title, iconNode: <AppIcon app={app} size={ICON_SIZES.list} letter />, onClick: () => onPick(app) }))
    : [{ label: t('No other app is open'), disabled: true }]
  if (onFile) items.push({ label: t('Choose a file…'), icon: FolderOpen, divider: true, onClick: onFile })

  return (
    <>
      <SettingRow label={t('Add an app')} desc={desc} about={about} off={disabled}>
        <button type="button" ref={button} className="setting-button" disabled={disabled} onClick={() => void open()}>
          {t('Add app…')}
        </button>
      </SettingRow>
      {menu && <ContextMenu x={menu.x} y={menu.y} alignRight onClose={() => setMenu(null)} items={items} />}
    </>
  )
}
