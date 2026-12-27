// Opening Settings on one section from elsewhere: a module's ⚙️ (Video, Games), the Hardware
// widget's menu, an error's button (Mail, Reminders), the taskbar battery and air purifier, the phone's "Send to PC" tile. App.tsx listens.
export type SettingsStart = 'video' | 'games' | 'hardware' | 'mouse-battery' | 'air-purifier' | 'spotify' | 'shortcuts' | 'pc' | 'mail' | 'alerts' | FolderRulesStart

// Settings → Video → Sorting into folders, on one folder (its window's "Rules…")
type FolderRulesStart = `folder-rules ${string}`
export const openFolderRules = (folderId: string) => openSettings(`folder-rules ${folderId}`)
export const folderOfStart = (start: SettingsStart | undefined) => (start?.startsWith('folder-rules ') ? start.slice('folder-rules '.length) : undefined)

export function openSettings(start: SettingsStart) {
  window.dispatchEvent(new CustomEvent<SettingsStart>('open-settings', { detail: start }))
}

export function listenOpenSettings(open: (start: SettingsStart) => void) {
  const listener = (event: Event) => open((event as CustomEvent<SettingsStart>).detail)
  window.addEventListener('open-settings', listener)
  return () => window.removeEventListener('open-settings', listener)
}
