import { useEffect, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import { plural, t } from './i18n'
import { currentZoom } from './appearance'
import { CountBadge } from './CountBadge'
import { PhoneCards } from './PhoneCards'
import { notConnected } from './PhoneSettings'
import { useLink, usePairing } from './phoneLink'
import { dismissPhoneNotices, usePhoneNotices } from './phoneNotices'
import { isPcApp } from './platform'

// The 📱 button in the title bar, before the sync cloud (PC only, once a phone is paired; mockup
// phone-notifications.html, 1A and 1C). Its blue count = the phone's notifications right now
// (Silent ones too). A green dot on its corner while the phone is connected, an empty ring and a
// much dimmer phone while not (mockup phone-link-status.html, 1B); the list's top line says it too
// (2B). A click drops the list down from it, over the note, like a menu: closes on a click
// outside, Escape or the button. While the link is down the list stays open and says so; it fills
// again by itself when the phone is back.
export default function PhoneButton() {
  const pairing = usePairing()
  const link = useLink()
  const { notices, apps } = usePhoneNotices()
  const [place, setPlace] = useState<{ right: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!place) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPlace(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [place])

  if (!isPcApp() || !pairing) return null

  const toggle = () => {
    if (place || !button.current) return setPlace(null)
    const rect = button.current.getBoundingClientRect()
    const zoom = currentZoom()
    // Its right edge under the button's, moved right if a narrow window would cut its left side
    // (its width: index.css, .phone-drop)
    const page = window.innerWidth / zoom
    const width = Math.min(400, page - 24)
    setPlace({ right: Math.min((window.innerWidth - rect.right) / zoom, page - width - 12), top: rect.bottom / zoom + 4 })
  }
  const count = link.connected ? notices.length : 0
  const label = link.connected ? t('Phone notifications') : `${pairing.name} · ${notConnected(link)}`

  return (
    <>
      <button
        ref={button}
        className={`phone-button${link.connected ? ' connected' : ''}${place ? ' open' : ''}`}
        onClick={toggle}
        title={label}
        aria-label={label}
      >
        <Smartphone size={18} />
        <span className="link-dot" />
        <CountBadge count={count} title={plural(count, '{n} notification on the phone', '{n} notifications on the phone')} />
      </button>
      {place && (
        <div className="menu-backdrop" onMouseDown={() => setPlace(null)}>
          <div className="phone-drop" style={place} onMouseDown={(e) => e.stopPropagation()}>
            <div className={`reminder-alerts-head${link.connected ? ' connected' : ''}`}>
              <span>
                {count > 0 ? `${plural(count, '{n} notification', '{n} notifications')} · ${pairing.name}` : pairing.name}
              </span>
              <span className="phone-drop-right">
                <span className="link-tag">{link.connected ? t('Connected') : t('Not connected')}</span>
                {count > 1 && <button onClick={() => dismissPhoneNotices(notices.map((notice) => notice.key))}>{t('Dismiss all')}</button>}
              </span>
            </div>
            {!link.connected ? (
              <div className="phone-drop-empty">{notConnected(link)}</div>
            ) : count === 0 ? (
              <div className="phone-drop-empty">{t('No notifications on the phone')}</div>
            ) : (
              <PhoneCards notices={notices} apps={apps} onDismiss={(notice) => dismissPhoneNotices([notice.key])} />
            )}
          </div>
        </div>
      )}
    </>
  )
}
