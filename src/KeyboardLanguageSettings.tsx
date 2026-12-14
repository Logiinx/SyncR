import { ModuleSwitch } from './SettingsCard'
import { t } from './i18n'
import { saveKeyboardLanguage, useKeyboardLanguage } from './keyboardLanguage'

// Settings → Keyboard language (PC): on or off. Where the badge shows and its size: Alerts →
// Badges (BadgeSettings.tsx), shared with Window Layout.

export default function KeyboardLanguageSection() {
  const settings = useKeyboardLanguage()
  return (
    <ModuleSwitch
      name={t('Keyboard language')}
      desc={t('A FR or EN badge each time the language changes.')}
      about={t('For a moment, in a corner of a screen (Alerts → Badges). A click on it switches to the next language. Off: nothing shows. This device only.')}
      on={settings.on}
      onChange={(on) => saveKeyboardLanguage({ on })}
    />
  )
}
