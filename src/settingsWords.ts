import { currentLanguage, t, type TextKey } from './i18n'
import { fr } from './fr'

// Hidden words that also find a setting in Settings' search (SettingsSearch.tsx), on top of its
// name: other words for the same thing, in English then French, whatever the app's language.
// The name in the other language is added by itself (otherWords), so it isn't repeated here.
// Keyed by the name as in t(): a setting, a subheading (its whole group shows) or a section (all of it).
const WORDS: Partial<Record<TextKey, string>> = {
  // Sections
  Notes: 'editor éditeur',
  Links: 'url',
  Alerts: 'notifications',
  Appearance: 'look interface',
  Mail: 'gmail email inbox courriel',
  Video: 'youtube twitch',
  'Hardware monitor': 'sensors capteurs widget',
  'Record performance': 'log logs data journal données',
  Saved: 'exclude exclure exception ignore ignorer never recorded jamais',
  'Performance overlay': 'fps frames images games jeux dlss latency lag delay latence délai',
  'GPU memory': 'vram video memory mémoire vidéo',
  '1% low': 'lows',
  'Last 10 seconds': 'graph graphique stutter saccade',
  'Distance from the edge': 'margin gap marge écart',
  'Always visible': 'alt tab background arrière-plan',
  Spotify: 'music musique',
  'Air purifier': 'levoit vesync',
  'Black screen': 'oled burn-in blackout',
  'Keyboard language': 'azerty qwerty',
  'A language for each app': 'per app automatic par application automatique',
  'Window Layout': 'arrange snap ranger',
  VirusTotal: 'antivirus malware scan explorer explorateur analyse',
  Sync: 'dropbox cloud backup sauvegarde',
  Phone: 'android mobile',
  PC: 'computer ordinateur',
  Accounts: 'login logins connexion',
  Shortcuts: 'keyboard hotkeys keys clavier touches',

  // Notes, Links
  Font: 'typeface',
  'Text size': 'zoom scale bigger smaller échelle agrandir réduire',
  'Smart typography': 'quotes dashes autocorrect guillemets tirets',
  'Color rules': 'highlight keywords surligner',
  'Link cards': 'preview thumbnail aperçu miniature',
  'Card on hover': 'preview aperçu',

  // Alerts
  Sound: 'ringtone sonnerie',
  'Google Calendar': 'events événements',
  'Postpone choices': 'snooze later',
  'Fade the pop-up': 'disappear disparaître',
  'Drag right': 'swipe',
  'Drag left': 'swipe',

  // Appearance
  Language: 'french english français anglais',
  'App size': 'zoom scale bigger smaller échelle agrandir réduire',
  Animations: 'motion effects transitions mouvement effets',
  Background: 'dark theme black oled sombre thème noir',

  // App
  'Start with Windows': 'autostart startup boot launch démarrage',
  'Start hidden': 'minimized réduit',
  'Close to the tray': 'minimize quit exit réduire quitter',
  'Check for updates': 'version upgrade',
  Privacy: 'security password sécurité mot de passe',

  // Games, Mail
  'HowLongToBeat time': 'hltb playtime',
  'Instant mail': 'push',
  'Safe senders': 'spam trusted whitelist',

  // Video
  'New video cards': 'notifications',
  'Fit the window to the video': 'aspect ratio format',
  'Normal volume': 'sound loudness son',
  'Black player': 'dark oled sombre',
  'Play the next video': 'autoplay automatic automatique',
  Quality: 'resolution 1080p 4k hd résolution définition',
  'Subtitle language': 'captions cc',
  Extensions: 'addons plugins',

  // Hardware, Mouse battery, Spotify, Black screen
  'Refresh every': 'interval frequency intervalle fréquence',
  'Always on top': 'foreground premier plan',
  'Hide during full screen': 'fullscreen',
  'Other screen in full screen': 'fullscreen monitor moniteur',
  'Hide from screen captures': 'recording enregistrement video vidéo screenshot obs shadowplay stream',
  Theme: 'dark light black sombre clair noir',
  Opacity: 'transparency transparence',
  'Temperatures in': 'celsius fahrenheit units unités',
  'Color hot temperatures': 'limits limites',
  'Low battery': 'charge recharge',
  'Evening warning': 'charge recharge',
  'Now playing': 'song chanson',
  'Colors from the cover': 'album',
  Frame: 'border outline bordure contour',
  Darkness: 'opacity brightness dim opacité luminosité',

  // Phone, PC, Sync, Accounts
  'Phone notifications': 'sms messages',
  'Save received files in': 'downloads folder téléchargements dossier',
  'Lock with your fingerprint': 'biometric pin biométrie',
  'Lock when you’re away': 'idle inactivity automatic timeout inactivité automatique',
  'Lock with Windows': 'session screen écran',
  'Create a passphrase': 'password encryption mot de passe chiffrement',
  'Passphrase needed': 'password encryption mot de passe chiffrement',
  'Dropbox account': 'disconnect logout déconnecter',
  Proxy: 'cloudflare worker server serveur',
}

// Lower case, without accents ("Réglé" → "regle")
export function fold(text: string) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

// Every text of the app as shown now → its other words. Made once per language.
let made: { language: string; words: Map<string, string[]> } | null = null

// The words that also find what's shown under this name: the ones above, and its name in the
// other language (without the small ones: "la", "de", "to"…). Folded.
export function otherWords(shown: string): string[] {
  const language = currentLanguage()
  if (made?.language !== language) {
    const words = new Map<string, string[]>()
    for (const key of Object.keys(fr) as TextKey[]) {
      const other = language === 'fr' ? key.split('|')[0] : fr[key]
      const found = [
        ...fold(other).split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2),
        ...fold(WORDS[key] ?? '').split(' ').filter(Boolean),
      ]
      const name = t(key)
      words.set(name, [...(words.get(name) ?? []), ...found])
    }
    made = { language, words }
  }
  return made.words.get(shown) ?? []
}
