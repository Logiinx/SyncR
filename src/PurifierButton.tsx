import { useRef, useState } from 'react'
import { Fan } from 'lucide-react'
import { useAirPurifier } from './airPurifier'
import { currentZoom } from './appearance'
import { useBack } from './backStack'
import { useMenuEscape } from './ContextMenu'
import { decimal } from './i18n'
import { openSettings } from './openSettings'
import { isPcApp } from './platform'
import { checkNow, send, useLive } from './purifierLive'
import { PurifierPanel, purifierClass } from './PurifierRemote'
import { queueAction } from './purifierQueueRun'
import { tipNow } from './purifierStrip'
import { useVesyncAccount } from './vesync'

const WIDTH = 300 // the remote's (CSS pixels)

// The air purifier's button in the title bar, before the 📱 (PC, Settings → Air purifier → In SyncR;
// mockup purifier-in-app-and-queue.html, 1B): the fan and the PM2.5 number in its ring's color, dim
// while it's off or VeSync doesn't answer, the taskbar strip's tooltip. A click drops the remote
// (PurifierRemote.tsx) down from it, over the note, like the 📱 list: closes on a click outside,
// Escape, the mouse's back button or the button. No button while signed out, as for the strip.
export default function PurifierButton() {
  const settings = useAirPurifier()
  const account = useVesyncAccount()
  const live = useLive()
  const [place, setPlace] = useState<{ right: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const close = () => setPlace(null)
  const shown = isPcApp() && settings.on && settings.inSyncR && !!account?.signedIn && !!account.purifier
  useMenuEscape(close, shown && !!place)
  useBack(close, shown && !!place, box)
  if (!shown) return null

  // Under the button, right edges lined up, moved right if a narrow window would cut its left side
  // (its width: index.css, .strip-popup); reads right away, as the strip's does when it opens
  const toggle = () => {
    if (place || !button.current) return close()
    const rect = button.current.getBoundingClientRect()
    const zoom = currentZoom()
    const right = Math.min((window.innerWidth - rect.right) / zoom, window.innerWidth / zoom - WIDTH - 12)
    setPlace({ right: Math.max(0, right), top: rect.bottom / zoom + 4 })
    void checkNow()
  }
  const { status, problem } = live
  const on = !!status?.on
  const level = on && !problem && status?.airLevel ? ` level-${status.airLevel}` : ''

  return (
    <>
      <button ref={button} className={`purifier-button${on && !problem ? ' on' : ''}${place ? ' open' : ''}`} onClick={toggle} title={tipNow(live)}>
        <Fan size={18} />
        <span className={`sidebar-purifier-value${level}`}>{on && status?.pm25 != null ? decimal(status.pm25, 0) : '–'}</span>
      </button>
      {place && (
        <div className="menu-backdrop" onMouseDown={close}>
          <div ref={box} className={`strip-popup downward ${purifierClass(live)}`} style={place} onMouseDown={(e) => e.stopPropagation()}>
            <PurifierPanel
              live={live}
              change={send}
              queue={queueAction}
              onSettings={() => {
                close()
                openSettings('air-purifier')
              }}
            />
          </div>
        </div>
      )}
    </>
  )
}
