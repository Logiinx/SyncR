import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react'
import { Check, Clipboard, PhoneIncoming, PhoneOff, Reply, SendHorizontal, Smartphone, Upload, X } from 'lucide-react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { plural, t } from './i18n'
import { ErrorLine } from './ErrorBox'
import { formatDue } from './reminders'
import { lineTime } from './dates'
import { firstLetter } from './MailCards'
import CardBar, { CornerClose, LineButtons, type BarButton } from './CardBar'
import { DISMISS_SIDES, DragRow } from './MailDrag'
import { sendFromPopup } from './popupWindow'
import { clipNoteText, type ClipNote } from './phoneClipboard'
import { chatId, pressPhoneButton, type ChatMessage, type NoticeButton, type NoticeChat, type PhoneApp, type PhoneNotice } from './phoneNotices'

// The phone's notifications as cards and rows (mockup phone-notifications.html, 1A/1C and 2): the
// look of the pop-up's email cards (MailCards.tsx). A strip in the app's color (taken from its
// icon), the contact's photo or else the app's icon, who + when, the app (small icon + name), the
// text (a chat app's: its last 4 messages as bubbles, mockup phone-messages.html 6). The newest as
// a card, the older ones as one-line rows; a click on a row opens it as a card, again closes it.
// In the 📱 list (PhoneButton.tsx) and the PC pop-up (ReminderPopup.tsx).

export const png = (base64: string) => `data:image/png;base64,${base64}`

// The app's color from its icon: the average of its opaque pixels, the colorful ones counting
// more. A gray or black icon (no clear color): the accent blue. Kept per icon (memory only).
const colors = new Map<string, string | null>()

function iconColor(icon: string): Promise<string | null> {
  return new Promise((done) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return done(null)
      context.drawImage(image, 0, 0, 32, 32)
      const pixels = context.getImageData(0, 0, 32, 32).data
      let r = 0, g = 0, b = 0, weight = 0, colorful = 0, count = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 200) continue
        const [pr, pg, pb] = [pixels[i], pixels[i + 1], pixels[i + 2]]
        const saturation = (Math.max(pr, pg, pb) - Math.min(pr, pg, pb)) / 255
        const w = saturation * saturation + 0.01
        r += pr * w
        g += pg * w
        b += pb * w
        weight += w
        colorful += saturation
        count++
      }
      if (!count || colorful / count < 0.12) return done(null)
      // Light enough to show on the dark background
      const lift = Math.max(1, 150 / Math.max(r / weight, g / weight, b / weight))
      const channel = (sum: number) => Math.min(255, Math.round((sum / weight) * lift))
      done(`rgb(${channel(r)} ${channel(g)} ${channel(b)})`) // i18n-ok
    }
    image.onerror = () => done(null)
    image.src = png(icon)
  })
}

export function useAppColor(icon: string | null) {
  const [, setReady] = useState(0)
  useEffect(() => {
    if (!icon || colors.has(icon)) return
    let live = true
    void iconColor(icon).then((color) => {
      colors.set(icon, color)
      if (live) setReady((n) => n + 1)
    })
    return () => {
      live = false
    }
  }, [icon])
  return (icon && colors.get(icon)) || 'var(--link)'
}

// The round picture: the contact's photo, else the app's icon, else the app name's first letter
// (`appId`: the app's package name, when its name isn't known)
export function Picture({ picture, app, appId }: { picture: string | null; app: PhoneApp | undefined; appId: string }) {
  const shown = picture ?? app?.icon
  if (shown) return <img className="phone-picture" src={png(shown)} alt="" />
  return <span className="mail-letter">{firstLetter(app?.name ?? appId)}</span>
}

// A group's senders each in one of the notes' text colors, always the same for a name
const SENDER_COLORS = ['orange', 'purple', 'green', 'pink', 'yellow', 'blue', 'red'] // i18n-ok
function senderColor(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return `var(--text-${SENDER_COLORS[Math.abs(hash) % SENDER_COLORS.length]})` // i18n-ok
}

// A chat message as a bubble, theirs left, yours right in blue; `named`: its sender's name above
// (groups). In the chat view (PhoneChats.tsx) and chat notifications' cards.
export function ChatBubble({ message, named }: { message: ChatMessage; named?: boolean }) {
  return (
    <span className={`phone-bubble${message.from === null ? ' me' : ''}`}>
      {named && message.from !== null && (
        <span className="phone-bubble-from" style={{ color: senderColor(message.from) }}>
          {message.from}
        </span>
      )}
      <span className="phone-bubble-text">{message.text}</span>
    </span>
  )
}

// A chat message as one line (rows): "You: …", in a group "Ana: …"
export function messageLine(message: ChatMessage, group: boolean) {
  if (message.from === null) return t('You: {text}', { text: message.text })
  return group ? t('{name}: {text}', { name: message.from, text: message.text }) : message.text
}

// A chat notification's card: its last 4 messages as bubbles (a click opens the whole chat in the
// 📱 list); a group's sender named when it changes
const CARD_BUBBLES = 4

function CardBubbles({ chat }: { chat: NoticeChat }) {
  const shown = chat.messages.slice(-CARD_BUBBLES)
  return (
    <span className="phone-card-chat">
      {shown.map((message, i) => (
        <ChatBubble key={i} message={message} named={chat.group && (i === 0 || shown[i - 1].from !== message.from)} />
      ))}
    </span>
  )
}

const dismissButton = (onDismiss: () => void): BarButton => ({ label: t('Dismiss'), icon: <X size={15} />, end: 'close', onClick: onDismiss })
// The PC pop-up's ✕: only closes the card, it stays on the phone and in the 📱 list (user, 2026-12-05)
const closeButton = (onClose: () => void): BarButton => ({ label: t('Close'), icon: <X size={15} />, end: 'close', onClick: onClose })

// The reply box in the bar's place (mockup 2.2): Enter sends, Shift+Enter starts a new line (it
// grows to about 4 lines), Escape or ✕ closes it. Not sent (link down, notification gone): the
// text stays, with "Not sent" in red. In the pop-up it takes the keyboard (the pop-up never does
// otherwise, popupWindow.ts). In a chat (PhoneChats.tsx): no ✕ (`onClose` none), it stays open and
// empties once sent, and Escape closes the 📱 list; grayed (`disabled`) while it can't answer.
export function ReplyBox({ onSend, onClose, placeholder, disabled }: {
  onSend: (text: string) => Promise<boolean>
  onClose?: () => void
  placeholder?: string
  disabled?: boolean
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  // Opened by a click (Reply, a chat): the window takes the keyboard. Usable again later with no
  // click (link back, a new message): only the field, and only if the window already has the
  // keyboard and no other text field has it, or SyncR would jump in front of the app in use.
  const opened = useRef(false)
  useEffect(() => {
    const onOpen = !opened.current
    opened.current = true
    if (disabled) return
    if (onOpen) {
      void getCurrentWindow()
        .setFocus()
        .catch(() => {})
        .finally(() => field.current?.focus())
      return
    }
    const active = document.activeElement as HTMLElement | null
    const typing =
      active !== field.current &&
      (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || !!active?.isContentEditable)
    if (document.hasFocus() && !typing) field.current?.focus()
  }, [disabled])
  const busy = useRef(false) // at once, so Enter pressed twice sends only once
  const send = async () => {
    if (!text.trim() || busy.current) return
    busy.current = true
    setSending(true)
    setFailed(false)
    const done = await onSend(text)
    busy.current = false
    setSending(false)
    if (!done) setFailed(true)
    else if (onClose) onClose()
    else setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && onClose) {
      e.stopPropagation() // closes the box, not the 📱 list
      onClose()
    } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void send()
    }
  }
  return (
    <div className="phone-reply">
      <div className="card-field-row">
        <textarea
          ref={field}
          className="card-field"
          rows={1}
          value={text}
          placeholder={placeholder ?? t('Reply')}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value)
            setFailed(false)
          }}
          onKeyDown={onKey}
        />
        <button className="card-field-send" disabled={disabled || !text.trim() || sending} onClick={() => void send()}>
          <SendHorizontal size={14} />
          {t('Send')}
        </button>
        {onClose && (
          <button className="phone-reply-close" title={t('Cancel')} aria-label={t('Cancel')} onClick={onClose}>
            <X size={15} />
          </button>
        )}
      </div>
      {failed && <div className="phone-card-problem"><ErrorLine>{t('Not sent')}</ErrorLine></div>}
    </div>
  )
}

// The phone is ringing (mockup phone-calls.html, A): who, "Incoming call" in green (another app's
// call: its icon and name too), a red Decline. Gone once answered, declined or missed (D), never
// fades. ✕ (pop-up only) hides the card, the phone keeps ringing. Can't be dragged aside: that
// would look like declining. No Decline when the phone couldn't find it: only who's calling.
function CallCard({ notice, app, onClose }: { notice: PhoneNotice; app: PhoneApp | undefined; onClose?: () => void }) {
  const pressing = useRef(false) // at once, so a double click presses only once
  const [failed, setFailed] = useState(false)
  const decline = notice.buttons[0]
  const press = async () => {
    if (pressing.current) return
    pressing.current = true
    setFailed(false)
    const done = await pressPhoneButton(notice.key, decline.index)
    pressing.current = false
    setFailed(!done)
  }
  const bar: BarButton[] = [
    ...(decline ? [{ label: t('Decline'), icon: <PhoneOff size={15} />, danger: true, onClick: () => void press() }] : []),
    ...(onClose ? [closeButton(onClose)] : []),
  ]
  const lone = !decline && !!onClose // nothing but ✕: in the corner
  const name = notice.title || t('Unknown number')
  const named = /\p{L}/u.test(notice.title) // a contact, not a number
  const style = { '--card-edge': 'var(--text-green)', '--account': senderColor(notice.title) } as CSSProperties
  return (
    <div className={`reminder-alert bar-card phone-card call-card${lone ? ' corner-card' : ''}`} style={style}>
      <div className="reminder-alert-body">
        <span className="mail-card-top">
          {notice.picture ? (
            <img className="phone-picture" src={png(notice.picture)} alt="" />
          ) : (
            <span className={`mail-letter${named ? '' : ' call-card-number'}`}>{named ? firstLetter(notice.title) : <PhoneIncoming size={16} />}</span>
          )}
          <span className="mail-card-who">
            <span className="mail-card-line">
              <span className="mail-card-from" title={name}>{name}</span>
            </span>
            <span className="mail-card-account">
              <span className="call-card-state">
                <PhoneIncoming size={13} />
                {t('Incoming call')}
              </span>
              {!notice.call?.own && (
                <>
                  ·{app?.icon && <img className="phone-app-icon" src={png(app.icon)} alt="" />}
                  <span className="mail-alert-account">{app?.name ?? notice.app}</span>
                </>
              )}
            </span>
          </span>
        </span>
      </div>
      {lone ? <CornerClose button={closeButton(onClose)} /> : bar.length > 0 && <CardBar buttons={bar} />}
      {failed && <div className="phone-card-problem"><ErrorLine>{t('Not done on the phone')}</ErrorLine></div>}
    </div>
  )
}

// The ringing calls, above everything else in the pop-up and the 📱 list (there without ✕)
export function CallCards({ calls, apps, onClose }: { calls: PhoneNotice[]; apps: Record<string, PhoneApp>; onClose?: (keys: string[]) => void }) {
  return calls.map((notice) => (
    <CallCard key={notice.key} notice={notice} app={apps[notice.app]} onClose={onClose && (() => onClose([notice.key]))} />
  ))
}

// One notification, as a card or a row. The same outer box either way: a row opening into a card
// stays in place (a removed box slides away: animations.ts, EXITS). The card's bar: Reply (blue),
// the notification's own buttons ("Mark as read"…), ✕; a row: Reply and ✕ as icons (Reply opens
// it as a card with the box open). A chat's notification in the 📱 list: a click on its row, or on
// its card's top (even the newest), opens the chat instead (`onClick` set by PhoneCards).
function PhoneItem({ notice, app, card, fading, replying, onReply, close, onClick }: {
  notice: PhoneNotice
  app: PhoneApp | undefined
  card: boolean
  fading: boolean // fading out by itself (the pop-up)
  replying: boolean // the reply box is open
  onReply: (open: boolean) => void
  close: BarButton // ✕: Dismiss (📱 list) or Close (pop-up)
  onClick?: () => void // a row opens as a card, an opened row closes again; none on the newest card
}) {
  const chat = notice.chat?.messages.length ? notice.chat : null
  const color = useAppColor(app?.icon ?? null)
  const pressing = useRef(false) // at once, so a double click presses only once
  const [failed, setFailed] = useState(false)
  const style = { '--card-edge': color, '--account': color } as CSSProperties
  const name = notice.title || app?.name
  const reply = notice.buttons.find((button) => button.reply)
  const replyButton: BarButton[] = reply ? [{ label: t('Reply'), icon: <Reply size={15} />, primary: true, onClick: () => onReply(true) }] : []
  const press = async (button: NoticeButton) => {
    if (pressing.current) return
    pressing.current = true
    setFailed(false)
    const done = await pressPhoneButton(notice.key, button.index)
    pressing.current = false
    setFailed(!done)
  }
  const line = chat ? messageLine(chat.messages.at(-1)!, chat.group) : notice.lines.at(-1)
  if (!card)
    return (
      <div className={`reminder-alert card-line${fading ? ' fading' : ''}`} style={style}>
        <button className="card-line-body" onClick={onClick}>
          <Picture picture={notice.picture} app={app} appId={notice.app} />
          <span className="card-line-name" title={name}>{name}</span>
          <span className="card-line-text" title={line}>{line}</span>
          <span className="mail-card-time">{lineTime(notice.time)}</span>
        </button>
        <LineButtons buttons={[...replyButton, close]} />
      </div>
    )
  const top = (
    <>
      <span className="mail-card-top">
        <Picture picture={notice.picture} app={app} appId={notice.app} />
        <span className="mail-card-who">
          <span className="mail-card-line">
            <span className="mail-card-from" title={name}>{name}</span>
            <span className="mail-card-time">{formatDue(notice.time)}</span>
          </span>
          <span className="mail-card-account">
            {notice.picture && app?.icon && <img className="phone-app-icon" src={png(app.icon)} alt="" />}
            <span className="mail-alert-account">{app?.name ?? notice.app}</span>
          </span>
        </span>
      </span>
      {chat ? <CardBubbles chat={chat} /> : notice.lines.length > 0 && <span className="phone-card-text">{notice.lines.join('\n')}</span>}
    </>
  )
  const bar: BarButton[] = [
    ...replyButton,
    ...notice.buttons.filter((button) => !button.reply).map((button) => ({ label: button.title, onClick: () => void press(button) })),
    close,
  ]
  // Nothing but ✕: no bar, the ✕ in the corner (CornerClose)
  const lone = bar.length === 1
  return (
    <div className={`reminder-alert bar-card phone-card${lone ? ' corner-card' : ''}${fading ? ' fading' : ''}`} style={style}>
      {onClick ? (
        <button className="reminder-alert-body" onClick={onClick}>
          {top}
        </button>
      ) : (
        <div className="reminder-alert-body">{top}</div>
      )}
      {replying && reply ? (
        <ReplyBox onSend={(text) => pressPhoneButton(notice.key, reply.index, text)} onClose={() => onReply(false)} />
      ) : lone ? (
        <CornerClose button={close} />
      ) : (
        <>
          <CardBar buttons={bar} />
          {failed && <div className="phone-card-problem"><ErrorLine>{t('Not done on the phone')}</ErrorLine></div>}
        </>
      )}
    </div>
  )
}

const flip = (keys: Set<string>, key: string, on: boolean) => {
  const next = new Set(keys)
  if (on) next.add(key)
  else next.delete(key)
  return next
}

// Dragged left or right: dismissed, like ✕ (the emails' drag, MailDrag.tsx; whatever the
// emails' sides are set to in Settings → Alerts: those name email actions)

// The newest as a card, the others as rows (newest first); `open` = rows opened as cards,
// `replying` = cards with the reply box open (told to the pop-up: those don't fade). Each one can
// be dragged aside to dismiss it (also on the phone); ✕ dismisses it too, or with `onClose` (the
// pop-up) only closes it. A chat's notification (row or card top) is opened by `onChat`: in the 📱
// list only those in `chats` (a kept chat's), in the pop-up (no `chats`) any.
export function PhoneCards({ notices, apps, fading, chats, onDismiss, onClose, onReplying, onChat }: {
  notices: PhoneNotice[]
  apps: Record<string, PhoneApp>
  fading?: Set<string> // the pop-up's cards fading out by themselves (phoneFadeKey)
  chats?: Set<string>
  onDismiss: (notice: PhoneNotice) => void
  onClose?: (notice: PhoneNotice) => void
  onReplying?: (keys: Set<string>) => void
  onChat?: (notice: PhoneNotice) => void
}) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [replying, setReplying] = useState<Set<string>>(new Set())
  const toggle = (key: string) => setOpen((now) => flip(now, key, !now.has(key)))
  const reply = (key: string, on: boolean) => {
    if (on) setOpen((now) => flip(now, key, true)) // a row's Reply opens it as a card
    setReplying((now) => flip(now, key, on))
  }
  // Gone from the phone: forgotten here too, or its next notification (a chat keeps its key) would
  // open with the reply box and take the keyboard
  const here = notices.map((notice) => notice.key).join('\n')
  useEffect(() => {
    const keys = new Set(here.split('\n'))
    const still = (now: Set<string>) => ([...now].every((key) => keys.has(key)) ? now : new Set([...now].filter((key) => keys.has(key))))
    setOpen(still)
    setReplying(still)
  }, [here])
  useEffect(() => {
    onReplying?.(replying)
  }, [replying]) // eslint-disable-line react-hooks/exhaustive-deps
  return notices.map((notice, i) => {
    const newest = i === 0
    const chat = onChat && notice.chat?.messages.length && (!chats || chats.has(notice.key))
    const click = chat ? () => onChat(notice) : newest ? undefined : () => toggle(notice.key)
    return (
      <DragRow key={notice.key} className="drag-card" sides={DISMISS_SIDES} unread={false} leaves={() => true} onDrag={() => onDismiss(notice)}>
        <PhoneItem
          notice={notice}
          app={apps[notice.app]}
          card={newest || open.has(notice.key)}
          fading={!!fading?.has(phoneFadeKey(notice.key))}
          replying={replying.has(notice.key)}
          onReply={(on) => reply(notice.key, on)}
          close={onClose ? closeButton(() => onClose(notice)) : dismissButton(() => onDismiss(notice))}
          onClick={click}
        />
      </DragRow>
    )
  })
}

// A card's key among the pop-up's fading cards (ReminderPopup.tsx)
export const phoneFadeKey = (key: string) => `phone:${key}` // i18n-ok

// The phone's cards for the pop-up's fade, as one text that stays the same until they change (a
// new list each time would restart the fade timers). `version` = when the phone last posted it:
// an updated card (a chat's new message) starts its delay again.
export const phoneFadeList = (notices: PhoneNotice[]) =>
  JSON.stringify(notices.map((notice) => [phoneFadeKey(notice.key), notice.posted]))

export const phoneFadeCards = (list: string, replying: Set<string>) =>
  (JSON.parse(list) as [string, number][]).map(([key, version]) => ({ key, version, opened: replying.has(key) }))

// In the PC pop-up, its own box below SyncR's (mockup popup-shared-look B2), or the phone's own
// window: a "📱 N phone notifications" line (the phone's color, Settings → Appearance) above them, its
// "Close all" from 2, like the emails' head. ✕ and Close all only close cards here (still on the
// phone and in the 📱 list); dragging one aside dismisses it on the phone too (user, 2026-12-05).
// A click on a chat's card or row closes it here too and opens the chat in SyncR (mockup
// phone-messages.html 5A).
export function PhonePopupCards({ notices, apps, fading, onDismiss, onClose, onReplying }: {
  notices: PhoneNotice[]
  apps: Record<string, PhoneApp>
  fading: Set<string>
  onDismiss: (keys: string[]) => void
  onClose: (keys: string[]) => void
  onReplying: (keys: Set<string>) => void
}) {
  if (notices.length === 0) return null
  return (
    <>
      <div className="reminder-alerts-head">
        <span className="alerts-head-title">
          <Smartphone size={13} className="icon-phone" />
          {plural(notices.length, '{n} phone notification', '{n} phone notifications')}
        </span>
        {notices.length > 1 && <button onClick={() => onClose(notices.map((notice) => notice.key))}>{t('Close all')}</button>}
      </div>
      <PhoneCards
        notices={notices}
        apps={apps}
        fading={fading}
        onDismiss={(notice) => onDismiss([notice.key])}
        onClose={(notice) => onClose([notice.key])}
        onReplying={onReplying}
        onChat={(notice) => {
          sendFromPopup({ id: chatId({ app: notice.app, id: notice.chat!.id }), action: 'phone-chat' })
          onClose([notice.key])
        }}
      />
    </>
  )
}

// Settings → Phone → Move by hand…: a sample card in a dashed frame, dragged anywhere, even to another
// screen (mockup phone-link-status.html, "Moving it by hand"). Done saves the place, Cancel or Esc
// doesn't (PhonePopup in ReminderPopup.tsx).
export function PhoneMoveFrame({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const drag = (e: MouseEvent) => {
    if (e.button === 0 && !(e.target as Element).closest('button')) void getCurrentWindow().startDragging()
  }
  const name = t('Sample card')
  const style = { '--card-edge': 'var(--link)', '--account': 'var(--link)' } as CSSProperties
  return (
    <div className="phone-move" onMouseDown={drag}>
      <div className="phone-move-head">
        <Smartphone size={14} />
        {t('Phone pop-up · drag me')}
      </div>
      <div className="reminder-alert bar-card phone-card" style={style}>
        <div className="reminder-alert-body">
          <span className="mail-card-top">
            <span className="mail-letter">{firstLetter(name)}</span>
            <span className="mail-card-who">
              <span className="mail-card-line">
                <span className="mail-card-from">{name}</span>
              </span>
              <span className="mail-card-account">
                <span className="mail-alert-account">{t('Phone')}</span>
              </span>
            </span>
          </span>
          <span className="phone-card-text">{t('Drag this frame where the phone’s notifications should show, then click Done.')}</span>
        </div>
        <CardBar buttons={[{ label: t('Cancel'), icon: <X size={15} />, onClick: onCancel }, { label: t('Done'), icon: <Check size={15} />, primary: true, onClick: onDone }]} />
      </div>
    </div>
  )
}

// The phone clipboard's short line (phoneClipboard.ts; mockup phone-send.html 3B option 1): with
// the phone's cards in the pop-up, 2 s, no buttons. Its strip red when it didn't work. Also files
// sent from Explorer (phoneFiles.ts), with the upload arrow of the 📱 list.
export function ClipLine({ note, fading }: { note: ClipNote; fading: boolean }) {
  const { text, failed } = clipNoteText(note)
  const style = failed ? ({ '--card-edge': 'var(--error)' } as CSSProperties) : undefined
  return (
    <div className={`reminder-alert clip-line${fading ? ' fading' : ''}`} style={style}>
      {note.what === 'files' ? <Upload size={15} /> : <Clipboard size={15} />}
      <span className="clip-line-text" title={text}>{text}</span>
    </div>
  )
}
