// Opening Settings on one section from elsewhere: a module's ⚙️ (Video, Games), the Hardware
// widget's menu, an error's button (Mail, Reminders), the taskbar battery and air purifier, VirusTotal's window, the phone's "Send to PC" tile. App.tsx listens.
export type SettingsStart = 'video' | 'games' | 'hardware' | 'mouse-battery' | 'air-purifier' | 'spotify' | 'virustotal' | 'shortcuts' | 'pc' | 'mail' | 'alerts'

export function openSettings(start: SettingsStart) {
  window.dispatchEvent(new CustomEvent<SettingsStart>('open-settings', { detail: start }))
}

export function listenOpenSettings(open: (start: SettingsStart) => void) {
  const listener = (event: Event) => open((event as CustomEvent<SettingsStart>).detail)
  window.addEventListener('open-settings', listener)
  return () => window.removeEventListener('open-settings', listener)
}
