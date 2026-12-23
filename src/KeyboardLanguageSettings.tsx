import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { ICON_SIZES } from './appIcons'
import AddAppRow from './AddAppRow'
import AppRuleLine, { AppIcon, TitleRows, appColor } from './AppRuleLine'
import ContextMenu from './ContextMenu'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import ShortcutRow from './ShortcutRow'
import { t } from './i18n'
import {
  addLanguageApp, changeLanguageApp, deleteLanguageApp, installedLanguage, languageName, readOpenApps, saveKeyboardLanguage, useKeyboardLanguage,
  type KeyboardLanguage, type LanguageApp,
} from './keyboardLanguage'
import type { OpenApp } from './openApps'

// Settings → Keyboard language (PC; mockup .claude/mockups/keyboard-language-apps.html, option B): the
// badge on or off (where it shows and its size: Alerts → Badges, BadgeSettings.tsx), the shortcut that
// switches the language (works with the rest off too), then a language for each app: its own switch, a
// line per app that opens its settings under it, and Add.

export default function KeyboardLanguageSection() {
  const settings = useKeyboardLanguage()
  return (
    <>
      <ModuleSwitch
        name={t('Keyboard language')}
        desc={t('A FR or EN badge each time the language changes.')}
        about={t('For a moment, in a corner of a screen (Alerts → Badges). A click on it switches to the next language. Off: nothing shows. This device only.')}
        on={settings.on}
        onChange={(on) => saveKeyboardLanguage({ on })}
      />
      <ShortcutRow
        id="switchLanguage"
        label={t('Shortcut')}
        desc={t('Switches to the next language, in any app.')}
        about={t('The next one in Windows’ list. Works with the badge off too. Not in apps run as administrator: Windows refuses.')}
      />
      <h4 className="settings-card-sub">{t('Apps')}</h4>
      <SettingRow
        label={t('A language for each app')}
        desc={t('Turned on when you go to the app. Leaving it brings back the language from before.')}
        about={t('Changed by hand inside the app, it stays that way until you leave. Works with the badge off too. Apps run as administrator are left alone. The list is synced, as a backup; on or off is for this device only.')}
      >
        <input type="checkbox" checked={settings.appsOn} onChange={(e) => saveKeyboardLanguage({ appsOn: e.target.checked })} />
      </SettingRow>
      <fieldset className="settings-part" disabled={!settings.appsOn}>
        <LanguageApps apps={settings.apps} />
      </fieldset>
    </>
  )
}

function LanguageApps({ apps }: { apps: LanguageApp[] }) {
  const [languages, setLanguages] = useState<KeyboardLanguage[] | null>(null) // Windows' own (null: not read yet)
  const [open, setOpen] = useState<string | null>(null) // the app whose settings show
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null) // right-click: Delete
  useEffect(() => {
    let gone = false
    readOpenApps().then((found) => !gone && setLanguages(found.languages), console.error)
    return () => {
      gone = true
    }
  }, [])

  async function readApps() {
    const found = await readOpenApps()
    setLanguages(found.languages)
    return found.apps
  }
  // Starts on a language that isn't the usual one (Windows' first)
  const pick = (app: OpenApp) => languages?.length && setOpen(addLanguageApp(app, languages[1] ?? languages[0]))
  const single = languages !== null && languages.length < 2

  return (
    <>
      {apps.map((app, index) => (
        <LanguageAppLine
          key={app.id}
          app={app}
          color={appColor(index)}
          languages={languages}
          open={open === app.id}
          onOpen={() => setOpen(open === app.id ? null : app.id)}
          onMenu={(e) => {
            e.preventDefault()
            setMenu({ id: app.id, x: e.clientX, y: e.clientY })
          }}
        />
      ))}
      <AddAppRow
        desc={single ? t('Windows has only one keyboard language: add another one in its settings.') : t('Pick it from the apps open now.')}
        disabled={!languages || single}
        read={readApps}
        onPick={pick}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[{ label: t('Delete'), icon: Trash2, danger: true, onClick: () => deleteLanguageApp(menu.id) }]}
        />
      )}
    </>
  )
}

// One app: its line (icon, name, its language), and once opened its settings under it. Right-click:
// Delete (no question: quickly added again).
function LanguageAppLine({ app, color, languages, open, onOpen, onMenu }: {
  app: LanguageApp
  color: string
  languages: KeyboardLanguage[] | null
  open: boolean
  onOpen: () => void
  onMenu: (e: React.MouseEvent) => void
}) {
  const list = languages ?? [app.language] // not read yet: its own is all there is to show
  const installed = installedLanguage(list, app.language)
  const name = languageName(installed ?? app.language, list)
  return (
    <AppRuleLine
      icon={<AppIcon app={app} size={ICON_SIZES.list} letter />}
      name={app.name}
      title={app.matchTitle ? app.title : undefined}
      detail={installed ? name : t('{language}: not set up on this PC', { language: name })}
      on={app.on}
      onChange={(on) => changeLanguageApp(app.id, { on })}
      open={open}
      onOpen={onOpen}
      onMenu={onMenu}
      color={color}
    >
      <SettingRow sub label={t('Language')}>
        <select
          value={installed?.layout ?? ''}
          onChange={(e) => {
            const language = list.find(({ layout }) => layout === Number(e.target.value))
            if (language) changeLanguageApp(app.id, { language })
          }}
        >
          {!installed && <option value="" disabled>{name}</option>}
          {list.map((language) => (
            <option key={language.layout} value={language.layout}>{languageName(language, list)}</option>
          ))}
        </select>
      </SettingRow>
      <TitleRows
        app={app}
        about={t('Only the app’s windows with this title get the language, like one site in a browser. Off: any window of the app. Its title when added: “{title}”', { title: app.savedTitle })}
        onChange={(change) => changeLanguageApp(app.id, change)}
      />
    </AppRuleLine>
  )
}
