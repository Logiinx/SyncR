import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { isAndroidApp } from './platform'

// Android app: a quick settings tile opens SyncR with a link: the purifier's (PurifierTile.kt)
// syncr-tile://purifier (its page) or syncr-tile://settings (Settings → Air purifier), "Send to
// PC"'s long-press (ClipboardTile.kt) syncr-tile://pc (Settings → PC); plus `at` so each is
// handled once (the link that started the app stays there after a reload). App.tsx opens what's
// asked. Returns a stop.
export type TileTarget = 'purifier' | 'settings' | 'pc'

const LINK = 'syncr-tile://' // i18n-ok
const HANDLED_KEY = 'syncr.purifierTile.handled' // i18n-ok

export function onTileOpen(open: (to: TileTarget) => void) {
  if (!isAndroidApp()) return () => {}
  const take = (urls: string[] | null) => {
    for (const url of urls ?? []) {
      if (!url.startsWith(LINK)) continue
      const link = new URL(url)
      const to = link.host
      if (to !== 'purifier' && to !== 'settings' && to !== 'pc') continue
      const at = link.searchParams.get('at') ?? ''
      if (at === localStorage.getItem(HANDLED_KEY)) continue
      localStorage.setItem(HANDLED_KEY, at)
      open(to)
    }
  }
  let stopped = false
  let stop = () => {}
  getCurrent().then(take).catch((e) => console.warn('No starting link', e))
  onOpenUrl(take).then((unlisten) => (stopped ? unlisten() : (stop = unlisten))).catch((e) => console.warn('No app links', e))
  return () => {
    stopped = true
    stop()
  }
}
