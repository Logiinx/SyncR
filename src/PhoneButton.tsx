import { useEffect, useRef, useState } from 'react'
import { Smartphone } from 'lucide-react'
import { plural, t } from './i18n'
import { currentZoom } from './appearance'
import { CountBadge } from './CountBadge'
import { PhoneCards } from './PhoneCards'
import { ChatRows, ChatView, chatId } from './PhoneChats'
import { notConnected } from './PhoneSettings'
import { useLink, usePairing, type LinkState } from './phoneLink'
import { dismissPhoneNotices, usePhoneChats, usePhoneNotices, type PhoneApp, type PhoneNotice } from './phoneNotices'
import { isPcApp } from './platform'
import { FillSwitch } from './tabLines'

// The 📱 button in the title bar, before the sync cloud (PC only, once a phone is paired; mockup
// phone-notifications.html, 1A and 1C). Its blue count = the phone's notifications right now
// (Silent ones too). A green dot on its corner while the phone is connected, an empty ring and a
// much dimmer phone while not (mockup phone-link-status.html, 1B); the list's top line has the same
// dot before the phone's name (2A). A click drops the list down from it, over the note, like a
// menu: closes on a click outside, Escape or the button. While the link is down the list stays
// open and says so; it fills again by itself when the phone is back.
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
            <PhoneDrop name={pairing.name} link={link} notices={count > 0 ? notices : []} apps={apps} />
          </div>
        </div>
      )}
    </>
  )
}

// Notifications or Chats (mockup phone-messages.html 2A): the last one picked, until the app closes
type Side = 'notices' | 'chats'
let lastSide: Side = 'notices'

// The list's inside, mounted only while it's open (the kept chats are read only then). The switch
// shows once a chat is kept; a chat opened (from its row or its notification) fills the list.
function PhoneDrop({ name, link, notices, apps }: {
  name: string
  link: LinkState
  notices: PhoneNotice[] // empty while not connected
  apps: Record<string, PhoneApp>
}) {
  const { chats, apps: chatApps } = usePhoneChats()
  const [picked, setPicked] = useState<Side>(lastSide)
  const [open, setOpen] = useState<string | null>(null) // chatId
  const side = chats.length > 0 ? picked : 'notices'
  const count = notices.length
  const chat = open ? chats.find((one) => chatId(one) === open) : undefined
  if (chat)
    return (
      <ChatView
        chat={chat}
        app={chatApps[chat.app] ?? apps[chat.app]}
        notice={notices.find((notice) => notice.key === chat.key)}
        onBack={() => setOpen(null)}
      />
    )
  const pick = (next: Side) => {
    lastSide = next
    setPicked(next)
  }
  const chatKeys = new Set(chats.flatMap((one) => (one.key ? [one.key] : [])))
  const openNotice = (key: string) => {
    const one = chats.find((kept) => kept.key === key)
    if (one) setOpen(chatId(one))
  }
  const sides = [
    {
      value: 'notices' as const,
      label: (
        <>
          {t('Notifications')}
          {count > 0 && <span className="phone-drop-count">{count}</span>}
        </>
      ),
    },
    { value: 'chats' as const, label: t('Chats') },
  ]
  return (
    <>
      <div className={`reminder-alerts-head${link.connected ? ' connected' : ''}`}>
        <span className="phone-drop-name">
          <span className="link-dot" />
          <span className="phone-drop-title">
            {count > 0 && chats.length === 0 ? `${plural(count, '{n} notification', '{n} notifications')} · ${name}` : name}
          </span>
        </span>
        {chats.length > 0 && <FillSwitch className="phone-drop-switch" options={sides} value={side} onChange={pick} label={t('Show')} />}
        {side === 'notices' && count > 1 && (
          <button onClick={() => dismissPhoneNotices(notices.map((notice) => notice.key))}>{t('Dismiss all')}</button>
        )}
      </div>
      {side === 'chats' ? (
        <ChatRows chats={chats} apps={{ ...apps, ...chatApps }} onOpen={(one) => setOpen(chatId(one))} />
      ) : !link.connected ? (
        <div className="phone-drop-empty">{notConnected(link)}</div>
      ) : count === 0 ? (
        <div className="phone-drop-empty">{t('No notifications on the phone')}</div>
      ) : (
        <PhoneCards
          notices={notices}
          apps={apps}
          chats={chatKeys}
          onDismiss={(notice) => dismissPhoneNotices([notice.key])}
          onChat={openNotice}
        />
      )}
    </>
  )
}
