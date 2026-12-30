import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Clipboard, Smartphone, Upload } from 'lucide-react'
import { plural, t } from './i18n'
import { useBack } from './backStack'
import { currentZoom } from './appearance'
import { CountBadge } from './CountBadge'
import { CallCards, PhoneCards } from './PhoneCards'
import { ChatRows, ChatView } from './PhoneChats'
import { notConnected } from './PhoneSettings'
import { useLink, usePairing, type LinkState } from './phoneLink'
import { OPEN_PHONE_CHAT } from './popupWindow'
import { chatId, dismissPhoneNotices, splitCalls, usePhoneChats, usePhoneNotices, type PhoneApp, type PhoneNotice } from './phoneNotices'
import { isPcApp } from './platform'
import { sendClipboardToPhone } from './phoneClipboard'
import { barShare, pickAndSend, sendDropped, useFileDrag, useSends, type SendRow } from './phoneFiles'
import { PhoneSends } from './PhoneSends'
import { FillSwitch } from './tabLines'

// The 📱 button in the title bar, before the sync cloud (PC only, once a phone is paired; mockup
// phone-notifications.html, 1A and 1C). Its blue count = the phone's notifications right now
// (Silent ones too). A green dot on its corner while the phone is connected, an empty ring and a
// much dimmer phone while not (mockup phone-link-status.html, 1B); the list's top line has the same
// dot before the phone's name (2A). A click drops the list down from it, over the note, like a
// menu: closes on a click outside, Escape or the button. While the link is down the list stays
// open and says so; it fills again by itself when the phone is back. A click on a chat's card in
// the PC pop-up opens the list on that chat (OPEN_PHONE_CHAT, mockup phone-messages.html 5A).
export default function PhoneButton() {
  const pairing = usePairing()
  const link = useLink()
  const { notices, apps } = usePhoneNotices()
  const [place, setPlace] = useState<{ right: number; top: number } | null>(null)
  // The chat to open first (from the pop-up); `asked` counts the asks, so each opens it anew
  const [start, setStart] = useState<{ chat: string; asked: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const sends = useSends()
  const fileDrag = useFileDrag()
  // The list was opened by files dragged onto the button (mockup phone-drop.html 1B): it closes
  // again when the drag ends elsewhere or stays away from it and the button
  const byDrag = useRef(false)

  // Under the button, its right edge under the button's, moved right if a narrow window would cut
  // its left side (its width: index.css, .phone-drop)
  const placeUnder = () => {
    if (!button.current) return null
    const rect = button.current.getBoundingClientRect()
    const zoom = currentZoom()
    const page = window.innerWidth / zoom
    const width = Math.min(490, page - 24)
    return { right: Math.min((window.innerWidth - rect.right) / zoom, page - width - 12), top: rect.bottom / zoom + 4 }
  }
  const close = () => {
    byDrag.current = false
    setStart(null)
    setPlace(null)
  }
  useBack(close, !!place, list) // the mouse's back button: an open chat first (PhoneChats.tsx)

  // A drag opened it: away from the list and the button ~0.3 s (the gap between them is crossed
  // quicker), or ended without sending (Esc, out of the window, dropped on a note) = closed again
  useEffect(() => {
    if (!fileDrag) {
      if (byDrag.current) close()
      return
    }
    if (!place || !byDrag.current) return
    let away: number | undefined
    const onOver = (e: Event) => {
      const target = e.target as Node
      if (button.current?.contains(target) || list.current?.contains(target)) {
        clearTimeout(away)
        away = undefined
      } else if (away === undefined) away = window.setTimeout(close, 300)
    }
    window.addEventListener('dragover', onOver, true)
    return () => {
      window.removeEventListener('dragover', onOver, true)
      clearTimeout(away)
    }
  }, [fileDrag, place])

  useEffect(() => {
    const onOpenChat = (e: Event) => {
      const chat = (e as CustomEvent<string>).detail
      setStart((now) => ({ chat, asked: (now?.asked ?? 0) + 1 }))
      setPlace(placeUnder())
    }
    window.addEventListener(OPEN_PHONE_CHAT, onOpenChat)
    return () => window.removeEventListener(OPEN_PHONE_CHAT, onOpenChat)
  }, [])

  useEffect(() => {
    if (!place) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [place])

  if (!isPcApp() || !pairing) return null

  const toggle = () => {
    setStart(null)
    setPlace(place ? null : placeUnder())
  }
  const { calls, others } = splitCalls(link.connected ? notices : [])
  const count = others.length
  const label = link.connected ? t('Phone notifications') : `${pairing.name} · ${notConnected(link)}`
  const share = barShare(sends)

  // Files from outside: reaching the button opens the list (mockup phone-drop.html 1B); dropped on
  // the button or anywhere in the list = sent (phoneFiles.ts), and the list stays open on the new
  // row (3A); not connected: refused
  const onDragOver = (e: DragEvent) => {
    if (!fileDrag) return
    e.preventDefault()
    e.dataTransfer.dropEffect = link.connected ? 'copy' : 'none'
    if (!place) {
      byDrag.current = true
      setStart(null)
      setPlace(placeUnder())
    }
  }
  const onDrop = (e: DragEvent) => {
    if (!fileDrag || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    if (!link.connected) return
    sendDropped(e.dataTransfer.files)
    byDrag.current = false
  }

  return (
    <>
      <button
        ref={button}
        className={`phone-button${link.connected ? ' connected' : ''}${place ? ' open' : ''}${fileDrag && link.connected ? ' drop-target' : ''}`}
        onClick={toggle}
        onDragOver={onDragOver}
        onDrop={onDrop}
        title={label}
        aria-label={label}
      >
        <Smartphone size={18} />
        <span className="link-dot" />
        <CountBadge count={count} title={plural(count, '{n} notification on the phone', '{n} notifications on the phone')} />
        {/* A send on its way, also with the list closed (mockup phone-send.html 2A) */}
        {share !== null && (
          <span className="phone-send-thin">
            <i style={{ width: `${share * 100}%` }} />
          </span>
        )}
      </button>
      {place && (
        // While files are dragged, the drag goes through the backdrop (to the button, the list)
        <div className={`menu-backdrop${fileDrag ? ' file-drag' : ''}`} onMouseDown={close}>
          <div
            ref={list}
            className={`phone-drop${fileDrag && link.connected ? ' drop-target' : ''}`}
            style={place}
            onMouseDown={(e) => e.stopPropagation()}
            onDragOver={onDragOver}
            onDrop={onDrop}
          >
            <PhoneDrop
              key={start?.asked ?? 0}
              name={pairing.name}
              link={link}
              dropping={fileDrag}
              notices={others}
              calls={calls}
              apps={apps}
              sends={sends}
              start={start?.chat ?? null}
            />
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
// `start`: the chat to open first (the pop-up's); not kept (any more): the list as usual.
function PhoneDrop({ name, link, dropping, notices, calls, apps, sends, start }: {
  name: string
  link: LinkState
  dropping: boolean // files from outside dragged over the window
  notices: PhoneNotice[] // empty while not connected
  calls: PhoneNotice[] // ringing now: on top, on both sides of the switch, not counted
  apps: Record<string, PhoneApp>
  sends: SendRow[]
  start: string | null // chatId
}) {
  const { chats, apps: chatApps, read } = usePhoneChats()
  const [picked, setPicked] = useState<Side>(lastSide)
  const [open, setOpen] = useState<string | null>(start) // chatId
  if (open && !read) return null // the kept chats not read yet: no flash of the list first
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
  const openNotice = (notice: PhoneNotice) => {
    const one = chats.find((kept) => kept.key === notice.key)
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
          <span className="phone-drop-title" title={name}>
            {count > 0 && chats.length === 0 ? `${plural(count, '{n} notification', '{n} notifications')} · ${name}` : name}
          </span>
        </span>
        {chats.length > 0 && <FillSwitch className="phone-drop-switch" options={sides} value={side} onChange={pick} label={t('Show')} />}
        {/* Files and what's copied, to the phone (phoneFiles.ts, phoneClipboard.ts; mockup phone-send.html 1A): grayed while not connected */}
        <button
          className="phone-drop-icon"
          onClick={() => void pickAndSend()}
          disabled={!link.connected}
          title={t('Send files to the phone')}
          aria-label={t('Send files to the phone')}
        >
          <Upload size={15} />
        </button>
        <button
          className="phone-drop-icon"
          onClick={sendClipboardToPhone}
          disabled={!link.connected}
          title={t('Send the clipboard to the phone')}
          aria-label={t('Send the clipboard to the phone')}
        >
          <Clipboard size={15} />
        </button>
        {side === 'notices' && count > 1 && (
          <button onClick={() => dismissPhoneNotices(notices.map((notice) => notice.key))}>{t('Dismiss all')}</button>
        )}
      </div>
      {/* Where to drop (mockup phone-drop.html 2A; dropping anywhere in the list counts) */}
      {dropping && (
        <div className="phone-drop-area-box">
          <div className={`phone-drop-area${link.connected ? '' : ' off'}`}>
            {link.connected ? (
              <>
                <Upload size={18} />
                <span>{t('Drop to send to {name}', { name })}</span>
              </>
            ) : (
              <>
                <span>{t('{name} isn’t connected', { name })}</span>
                <small>{t('Files can’t be sent now')}</small>
              </>
            )}
          </div>
        </div>
      )}
      <CallCards calls={calls} apps={apps} />
      <PhoneSends rows={sends} />
      {side === 'chats' ? (
        <ChatRows chats={chats} apps={{ ...apps, ...chatApps }} onOpen={(one) => setOpen(chatId(one))} />
      ) : !link.connected ? (
        <div className="phone-drop-empty">{notConnected(link)}</div>
      ) : count === 0 ? calls.length > 0 ? null : (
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
