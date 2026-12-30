import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { ChevronLeft, ExternalLink } from 'lucide-react'
import { useBack } from './backStack'
import { t } from './i18n'
import { formatDue } from './reminders'
import { lineTime } from './dates'
import { notConnected } from './PhoneSettings'
import { useLink } from './phoneLink'
import { isPcApp } from './platform'
import { GOOGLE_MESSAGES, openGoogleMessages } from './messagesWindow'
import { ChatBubble, messageLine, Picture, ReplyBox, useAppColor } from './PhoneCards'
import { chatId, pressPhoneButton, sameReply, type ChatMessage, type KeptChat, type PhoneApp, type PhoneNotice } from './phoneNotices'

// The phone's chats in the 📱 list (phase 4, step 3; mockup phone-messages.html 1A, 2A and 3):
// the Chats side of the list's switch (ChatRows) and one chat filling the list (ChatView). Built
// from the chat apps' notifications (Google Messages, WhatsApp…), kept by Rust until the PC app
// closes (usePhoneChats).

// Sent from the PC (memory only, until the app closes), by chat: shown at once, and "Sent from the
// PC" under them. The app usually adds your reply to its notification a moment later; that copy
// then takes its place (same text, not older than 5 min before).
const sentHere = new Map<string, { text: string; time: number }[]>()
const SAME_REPLY_MS = 5 * 60_000

type Bubble = ChatMessage & { here?: boolean }

function bubbles(chat: KeptChat): Bubble[] {
  const list: Bubble[] = chat.messages.map((message) => ({ ...message }))
  for (const sent of sentHere.get(chatId(chat)) ?? []) {
    const copy = list.find((m) => m.from === null && !m.here && sameReply(m.text, sent.text) && m.time >= sent.time - SAME_REPLY_MS)
    if (copy) {
      copy.here = true
      copy.text = sent.text // whole
    } else list.push({ from: null, text: sent.text, time: sent.time, here: true })
  }
  return list.sort((a, b) => a.time - b.time)
}

// One chat as a row (mockup 2A): unread (its notification still on the phone) in the app's color,
// read ones dim
function ChatRow({ chat, app, onOpen }: { chat: KeptChat; app: PhoneApp | undefined; onOpen: () => void }) {
  const color = useAppColor(app?.icon ?? null)
  const style = { '--card-edge': chat.key ? color : 'transparent' } as CSSProperties
  const last = bubbles(chat).at(-1)
  const text = last ? messageLine(last, chat.group) : '' // "You: …", in a group "Ana: …"
  return (
    <div className={`reminder-alert card-line${chat.key ? '' : ' phone-chat-read'}`} style={style}>
      <button className="card-line-body" onClick={onOpen}>
        <Picture picture={chat.picture} app={app} appId={chat.app} />
        <span className="card-line-name" title={chat.title || app?.name}>{chat.title || app?.name}</span>
        <span className="card-line-text" title={text}>{text}</span>
        {last && <span className="mail-card-time">{lineTime(last.time)}</span>}
      </button>
    </div>
  )
}

// The rows, then "↗ Open Google Messages" at the bottom right once a Google Messages chat is kept
// (PC, mockup 2A: its window for the history, new chats, pictures)
export function ChatRows({ chats, apps, onOpen }: { chats: KeptChat[]; apps: Record<string, PhoneApp>; onOpen: (chat: KeptChat) => void }) {
  const google = isPcApp() && chats.some((chat) => chat.app === GOOGLE_MESSAGES)
  return (
    <>
      {chats.map((chat) => (
        <ChatRow key={chatId(chat)} chat={chat} app={apps[chat.app]} onOpen={() => onOpen(chat)} />
      ))}
      {google && (
        <div className="phone-chats-foot">
          <button onClick={openGoogleMessages}>
            <ExternalLink size={13} />
            {t('Open Google Messages')}
          </button>
        </div>
      )}
    </>
  )
}

const STAMP_AFTER_MS = 60 * 60_000 // a time line before a message an hour or more after the last

// One chat filling the list (mockup 1A and 3): ← back, its picture, name and app; the messages as
// bubbles (theirs left, yours right in blue); the reply field, grayed with the reason while it can't
// answer (Reply needs the chat's notification on the phone). ← or Backspace (not in a field with
// text) or the mouse's back button goes back; Escape closes the whole list (PhoneButton.tsx).
export function ChatView({ chat, app, notice, onBack }: {
  chat: KeptChat
  app: PhoneApp | undefined
  notice: PhoneNotice | undefined // its notification now (chat.key), for its Reply button
  onBack: () => void
}) {
  const link = useLink()
  const [, setSent] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  useBack(onBack, true, back)
  const list = bubbles(chat)
  const reply = notice?.buttons.find((button) => button.reply)
  const why = !link.connected
    ? notConnected(link)
    : !chat.key
      ? t('Read on the phone: you can answer again at the next message')
      : !reply
        ? t('This app can’t be answered from the PC')
        : null

  // The field grayed while typing (link lost, read on the phone): the keys go to ← (Backspace)
  useEffect(() => {
    const active = document.activeElement as HTMLTextAreaElement | null
    if (why && (!active || active === document.body || active.disabled)) back.current?.focus()
  }, [why])

  // At the newest message on opening and when one arrives (their number stops growing at 500)
  const newest = list.at(-1)?.time
  useLayoutEffect(() => {
    const box = scroller.current
    if (box) box.scrollTop = box.scrollHeight
  }, [list.length, newest])

  const send = async (text: string) => {
    if (!chat.key || !reply) return false
    const done = await pressPhoneButton(chat.key, reply.index, text)
    if (done) {
      sentHere.set(chatId(chat), [...(sentHere.get(chatId(chat)) ?? []), { text, time: Date.now() }])
      setSent((n) => n + 1)
    }
    return done
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Backspace' || e.repeat) return
    const field = e.target as HTMLElement
    if ((field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && field.value) return
    e.preventDefault()
    onBack()
  }

  let before: Bubble | null = null
  const gaps = new Set(chat.gaps)
  return (
    <div className="phone-chat" onKeyDown={onKey}>
      <div className="phone-chat-head">
        <button ref={back} className="phone-chat-back" title={t('Back')} aria-label={t('Back')} onClick={onBack}>
          <ChevronLeft size={18} />
        </button>
        <Picture picture={chat.picture} app={app} appId={chat.app} />
        <span className="phone-chat-who">
          <span className="phone-chat-name" title={chat.title || app?.name}>{chat.title || app?.name}</span>
          <span className="phone-chat-app">{app?.name ?? chat.app}</span>
        </span>
        {isPcApp() && chat.app === GOOGLE_MESSAGES && (
          <button className="phone-chat-open" title={t('Open Google Messages')} aria-label={t('Open Google Messages')} onClick={openGoogleMessages}>
            <ExternalLink size={15} />
          </button>
        )}
      </div>
      <div className="phone-chat-messages" ref={scroller}>
        {list.map((message, i) => {
          const parts = []
          const gap = gaps.has(message.time) && before?.time !== message.time
          if (gap) gaps.delete(message.time)
          const stamp = !before || message.time - before.time >= STAMP_AFTER_MS
          if (stamp)
            parts.push(
              <div key={`s${i}`} className="phone-chat-stamp">
                {formatDue(message.time)}
              </div>,
            )
          if (gap)
            parts.push(
              <div key={`g${i}`} className="phone-chat-gap">
                {t('Messages written on the phone may be missing here')}
              </div>,
            )
          const named = chat.group && message.from !== null && (stamp || gap || before?.from !== message.from)
          parts.push(<ChatBubble key={i} message={message} named={named} />)
          if (message.here)
            parts.push(
              <div key={`h${i}`} className="phone-bubble-note">
                {t('Sent from the PC')}
              </div>,
            )
          before = message
          return parts
        })}
      </div>
      <ReplyBox
        key={chatId(chat)}
        onSend={send}
        placeholder={t('Reply to {name}', { name: chat.title || app?.name || '' })}
        disabled={!!why}
      />
      {why && <div className="phone-chat-why">{why}</div>}
    </div>
  )
}
