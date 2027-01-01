import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLanguage } from './i18n'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { loadBackground, type ScreenFor } from './desktop'
import { useDueReminders, type DueItem } from './dueReminders'
import { useMailAlerts, type MailAction, type MailAlert } from './mailAlerts'
import MailReader from './MailReader'
import CloseButton from './CloseButton'
import type { Crash } from './CrashBoundary'
import { CrashCard } from './CrashMessage'
import ImageViewer from './ImageViewer'
import { loadMailBody, prefetchMails } from './mailPrefetch'
import { useGmailAccounts } from './gmail'
import { MailCards } from './MailCards'
import { playEmailSound, playReminderSound } from './sounds'
import { ReminderCards } from './ReminderAlerts'
import { loadAppearance } from './appearance'
import {
  POPUP_WIDTH,
  saveMovedPhonePopup,
  sendFromPopup,
  setPhoneMoving,
  usePhoneMoving,
  usePhoneOwnWindow,
} from './popupWindow'
import { LOW_ALERT_ID, useLowAlert, type LowAlert } from './mouseBattery'
import { BatteryCard, FilterCard } from './BatteryCard'
import { FILTER_ALERT_ID, useFilterAlert, type FilterAlert } from './filterAlert'
import { useVideoAlerts } from './videoAlerts'
import { QueuedCard, useShownVideoAlerts, VideoCards, videoFadeKey } from './VideoAlertCards'
import { QUEUED_FADE_SECONDS, queuedAtOf, queuedFadeKey, useQueuedNote } from './queuedNote'
import { fitWhole, usePopupFit } from './popupFit'
import { useReader } from './popupReader'
import { useUnfold } from './popupUnfold'
import { closePhonePopped, dismissPhoneNotices, splitCalls, usePhonePopped, type PhonePopped } from './phoneNotices'
import { CallCards, ClipLine, phoneFadeCards, phoneFadeKey, phoneFadeList, PhoneMoveFrame, PhonePopupCards } from './PhoneCards'
import { CLIP_FADE_SECONDS, clipAtOf, clipFadeKey, closeClipNote, useClipNote } from './phoneClipboard'
import { fadeReceived, receivedFadeCards, receivedIdOf, useReceived, type Received } from './phoneReceived'
import { ReceivedCards } from './ReceivedCards'
import { closeVirusTotalCard, useVirusTotalCards, virusTotalFadeCards, virusTotalFadeKey, virusTotalIdOf, type VirusTotalCard } from './virustotalCards'
import { VirusTotalCards } from './VirusTotalPopup'
import { useLocked } from './appLock'
import LockedCards from './LockedCards'

// The page inside the desktop reminder pop-up window (opened by popupWindow.ts with
// ?view=reminder-popup, see main.tsx). Shows the due reminders, the mouse battery's and the air
// purifier filter's low warnings, VirusTotal's results,
// new emails, the phone's notifications (phase 3) and new videos of bell channels, plays a sound
// for new ones, keeps the window's part that exists around them, and sends button clicks to the main window.
// While SyncR is locked: one line each, without their words (LockedCards.tsx). The cards stay behind,
// hidden (index.css .popup-locked): a reply being typed isn't lost.
function ReminderPopup() {
  useLanguage()
  const due = useDueReminders()
  const mails = useMailAlerts()
  const battery = useLowAlert()
  const filter = useFilterAlert()
  const queued = useQueuedNote()
  const videos = useShownVideoAlerts(useVideoAlerts()) ?? []
  const popped = usePhonePopped()
  const phoneOwn = usePhoneOwnWindow()
  const phone = phoneOwn ? NO_PHONE : popped // in their own window (PhonePopup below)
  const { calls, others } = splitCalls(phone.notices)
  const clipNote = useClipNote()
  const clip = phoneOwn ? null : clipNote // with the phone's cards (phoneClipboard.ts)
  const locked = useLocked()
  const receivedCards = useReceived()
  const received = phoneOwn ? NO_RECEIVED : receivedCards // files from the phone, with its cards (phoneReceived.ts)
  const virusTotal = useVirusTotalCards()
  useGmailAccounts() // redraws the cards when an account's color changes
  usePopupSounds(due, mails, battery, filter, videos.map(({ alert }) => alert.id), virusTotal)
  const stackRef = useRef<HTMLDivElement>(null) // all the cards: the part of the window that exists
  const boxRef = useRef<HTMLDivElement>(null) // an open email's
  const pageRef = useRef<HTMLDivElement>(null) // what's in it

  // Each new mail's text is downloaded as soon as its card shows (memory only, mailPrefetch.ts)
  useEffect(() => prefetchMails(mails), [mails])

  // An email open to read, its card growing into it (popupReader.ts). Reminders that come due meanwhile
  // show above it.
  const reader = useReader(mails, locked, stackRef, boxRef)
  const { alert: open, phase, preparing } = reader
  const reading = phase === 'open' && !!open && !locked // nothing else is seen

  // A spinner on the card, only if preparing takes a moment (not downloaded yet)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!preparing) return
    const timer = window.setTimeout(() => setSlow(true), 150)
    return () => window.clearTimeout(timer)
  }, [preparing, open?.key])

  // The window around the cards, or the email being read (popupFit.ts)
  const fitRef = usePopupFit('popup', stackRef, reader.part)
  useUnfold(stackRef, `${reading} ${locked}`) // i18n-ok
  useUnfold(pageRef, `${phase}`) // i18n-ok
  useEffect(() => {
    if (phase === 'opening') return // has its room since `ready`
    const fitted = fitRef.current()
    if (phase === 'ready') void fitted.then(reader.show)
  }, [phase]) // eslint-disable-line react-hooks/exhaustive-deps
  // The same list until the cards change (a new one each time would restart the fade timers)
  const videoKeys = videos.map(({ alert }) => videoFadeKey(alert.id)).join(' ')
  const queuedKey = queued && queuedFadeKey(queued.at)
  const clipKey = clip && clipFadeKey(clip.at)
  const phoneList = phoneFadeList(others)
  const receivedFade = useSameList(receivedFadeCards(received))
  const virusTotalFade = useSameList(virusTotalFadeCards(virusTotal))
  const [replying, setReplying] = useState<Set<string>>(new Set()) // phone cards being answered: they don't fade
  const fadeCards = useMemo(
    () => [
      ...(battery ? [{ key: LOW_ALERT_ID }] : []),
      ...(filter ? [{ key: FILTER_ALERT_ID }] : []),
      ...virusTotalFade,
      ...mails,
      ...(videoKeys ? videoKeys.split(' ').map((key) => ({ key })) : []),
      ...phoneFadeCards(phoneList, replying),
      ...(queuedKey ? [{ key: queuedKey, fadeAfter: QUEUED_FADE_SECONDS }] : []),
      ...clipFade(clipKey),
      ...receivedFade,
    ],
    [battery, filter, virusTotalFade, mails, videoKeys, phoneList, replying, queuedKey, clipKey, receivedFade],
  )
  const { fading, paused } = useFade(fadeCards, !!open)
  const mailAction = (alert: MailAlert, action: MailAction) => sendFromPopup({ id: alert.key, action })
  // Above everything, also while an email is read
  const first = (
    <>
      {/* The phone is ringing */}
      <CallCards calls={calls} apps={phone.apps} onClose={closePhonePopped} />
      {due && <ReminderCards due={due} onAction={(item, action) => sendFromPopup({ id: item.key, action })} />}
      {battery && (
        <BatteryCard
          alert={battery}
          fading={fading.has(LOW_ALERT_ID)}
          onOpen={() => sendFromPopup({ id: LOW_ALERT_ID, action: 'battery-open' })}
          onDone={() => sendFromPopup({ id: LOW_ALERT_ID, action: 'battery-done' })}
        />
      )}
      {filter && (
        <FilterCard
          alert={filter}
          fading={fading.has(FILTER_ALERT_ID)}
          onOpen={() => sendFromPopup({ id: FILTER_ALERT_ID, action: 'filter-open' })}
          onDone={() => sendFromPopup({ id: FILTER_ALERT_ID, action: 'filter-done' })}
        />
      )}
    </>
  )
  // Separate cards with see-through gaps (mockup notifications.html, E): SyncR's own, then the
  // phone's, as in the phone's own window. A list with no cards isn't drawn (index.css).
  return (
    <>
    <div ref={stackRef} className={`popup-stack${locked ? ' popup-locked' : ''}${reading ? ' covered' : ''}`}>
    {locked && (
      <LockedCards
        due={due}
        battery={battery}
        filter={filter}
        mails={mails}
        videos={videos.map(({ alert }) => alert)}
        queued={queued}
        notices={phone.notices}
        received={received}
        clip={clip}
        virusTotal={virusTotal}
      />
    )}
    <div className="reminder-popup" role="alert">
      {first}
      <VirusTotalCards cards={virusTotal} fading={fading} />
      <MailCards
        alerts={mails}
        fading={fading}
        loadingKey={preparing && slow ? open?.key : null}
        onAction={mailAction}
        onRead={reader.read}
      />
      <VideoCards shown={videos} fading={fading} onAction={(alert, action) => sendFromPopup({ id: alert.id, action })} />
      {queued && (
        <QueuedCard
          note={queued}
          fading={fading.has(queuedFadeKey(queued.at))}
          paused={paused}
          onOpen={() => sendFromPopup({ id: String(queued.at), action: 'queued-open' })}
          onWatch={() => sendFromPopup({ id: String(queued.at), action: 'queued-watch' })}
          onUndo={() => sendFromPopup({ id: String(queued.at), action: 'queued-undo' })}
          onClose={() => sendFromPopup({ id: String(queued.at), action: 'queued-done' })}
        />
      )}
    </div>
    <div className="reminder-popup" role="alert">
      <PhonePopupCards
        notices={others}
        apps={phone.apps}
        fading={fading}
        onDismiss={dismissPhoneNotices}
        onClose={closePhonePopped}
        onReplying={(keys) => setReplying(new Set([...keys].map(phoneFadeKey)))}
      />
      <ReceivedCards cards={received} fading={fading} />
      {clip && <ClipLine note={clip} fading={fading.has(clipFadeKey(clip.at))} />}
    </div>
    </div>
    <div style={{ display: 'contents', ...(reader.size && { '--to-w': `${reader.size.width}px`, '--to-h': `${reader.size.height}px` }) } as CSSProperties}>
      {/* The same reader while prepared (unseen) and read, so the mail isn't loaded again when it shows */}
      {open && !locked && (
        <div ref={boxRef} className={preparing ? 'mail-grown preparing' : 'mail-grown'} inert={phase === 'closing'}>
          <div ref={pageRef} className="reminder-popup reading" role="alert">
            {first}
            <MailReader
              fitWidth
              loadBody={loadMailBody}
              onReady={reader.onReady}
              alert={open}
              onAction={(action) => reader.close(() => mailAction(open, action))}
              onBack={() => reader.close()}
            />
          </div>
        </div>
      )}
      {/* A picture clicked in the email, full size over it */}
      {!locked && <ImageViewer />}
    </div>
    </>
  )
}

const NO_PHONE: PhonePopped = { notices: [], apps: {} }
const NO_RECEIVED: Received[] = []
// Cards for the fade: the same list until one comes, goes or ends (progress alone changes nothing, or
// the fade timers would restart)
function useSameList<T>(cards: T[]) {
  const list = JSON.stringify(cards)
  return useMemo(() => JSON.parse(list) as T[], [list])
}
// The phone clipboard's line fades after its own 2 s, whatever the setting
const clipFade = (key: string | null) => (key ? [{ key, fadeAfter: CLIP_FADE_SECONDS }] : [])

// The phone's own pop-up window (Settings → Phone → Pop-up, a spot of its own: popupWindow.ts):
// only the phone's cards, sized and placed like the other pop-up, fading the same way (paused
// while the mouse is over this window). Move by hand…: a frame to drag instead (the cards wait,
// without fading); placed once, so it stays where it's dragged.
export function PhonePopup() {
  useLanguage()
  const phone = usePhonePopped()
  const clip = useClipNote()
  const received = useReceived()
  const moving = usePhoneMoving()
  const locked = useLocked() && !moving // the frame to drag has no words
  const listRef = useRef<HTMLDivElement>(null)
  const movingRef = useRef(moving)
  movingRef.current = moving
  const fitRef = usePopupFit('phone', listRef, () => (movingRef.current && listRef.current ? { width: POPUP_WIDTH, height: Math.ceil(listRef.current.getBoundingClientRect().height), whole: true } : null))
  useUnfold(listRef, `${moving} ${locked}`) // i18n-ok
  useEffect(() => {
    fitRef.current()
    if (!moving) return
    // Takes the keyboard (the user asked for it in Settings), for Esc
    void getCurrentWindow().setFocus().catch((error) => console.error(error))
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPhoneMoving(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moving]) // eslint-disable-line react-hooks/exhaustive-deps
  const { calls, others } = splitCalls(phone.notices)
  const phoneList = phoneFadeList(others)
  const [replying, setReplying] = useState<Set<string>>(new Set())
  const clipKey = clip && clipFadeKey(clip.at)
  const receivedFade = useSameList(receivedFadeCards(received))
  const fadeCards = useMemo(
    () => [...phoneFadeCards(phoneList, replying), ...receivedFade, ...clipFade(clipKey)],
    [phoneList, replying, receivedFade, clipKey],
  )
  const { fading } = useFade(fadeCards, moving)
  return (
    <div ref={listRef} className={locked ? 'popup-stack popup-locked' : 'popup-stack'}>
    {locked && <LockedCards notices={phone.notices} received={received} clip={clip} />}
    <div className={`reminder-popup${moving ? ' moving' : ''}`} role="alert">
      {!moving && <CallCards calls={calls} apps={phone.apps} onClose={closePhonePopped} />}
      {moving ? (
        <PhoneMoveFrame onDone={() => void saveMovedPhonePopup()} onCancel={() => setPhoneMoving(false)} />
      ) : (
        <PhonePopupCards
          notices={others}
          apps={phone.apps}
          fading={fading}
          onDismiss={dismissPhoneNotices}
          onClose={closePhonePopped}
          onReplying={(keys) => setReplying(new Set([...keys].map(phoneFadeKey)))}
        />
      )}
      {!moving && <ReceivedCards cards={received} fading={fading} />}
      {!moving && clip && <ClipLine note={clip} fading={fading.has(clipFadeKey(clip.at))} />}
    </div>
    </div>
  )
}

// One sound for what's new since the last change: the reminder sound if a reminder is among
// it (also when an email came at the same time), else the email sound (emails, low battery or
// filter, VirusTotal's results, videos). None for the phone's notifications: the phone plays its own.
function usePopupSounds(due: DueItem[] | undefined, mails: MailAlert[], battery: LowAlert | null, filter: FilterAlert | null, videos: string[], virusTotal: VirusTotalCard[]) {
  const results = virusTotal.filter(({ view }) => view.at !== 'uploading').map(({ id }) => virusTotalFadeKey(id)) // the user just closed an upload's window
  const heard = useRef(new Set<string>())
  useEffect(() => {
    if (!due) return
    const reminders = due.map((item) => `${item.key}@${item.dueAt}`)
    const keys = [...reminders, ...mails.map((mail) => mail.key), ...(battery ? [LOW_ALERT_ID] : []), ...(filter ? [FILTER_ALERT_ID] : []), ...results, ...videos.map(videoFadeKey)]
    if (reminders.some((key) => !heard.current.has(key))) playReminderSound()
    else if (keys.some((key) => !heard.current.has(key))) playEmailSound()
    heard.current = new Set(keys)
  }, [due, mails, battery, filter, videos.join(' '), results.join(' ')]) // eslint-disable-line react-hooks/exhaustive-deps
}

// Emails and the low battery and filter cards fade by themselves after the delay chosen in Settings → Alerts →
// Emails (never by default), counted from when each card appeared. Not while the mouse is over
// the pop-up or a mail is open to read: then every card starts its delay again afterwards.
// Opened (read) cards don't fade. A faded email goes as "missed" (mailAlerts.ts); its mail
// stays unread. A faded battery or filter card goes like ✕, a faded video card like ✕, a faded phone
// card only from the pop-up (still on the phone), a received files' card once ended (coming in:
// never), a VirusTotal card unless something was found or went wrong. The "Added to queue" card and the phone
// clipboard's line have their own few seconds (fadeAfter), whatever the setting.
const FADE_OUT_MS = 400 // the fade itself (index.css, .reminder-alert.fading)

// `version`: a card updated in place (a phone chat's new message) counts as new again.
function useFade(mails: { key: string; opened?: boolean; fadeAfter?: number; version?: number }[], reading: boolean) {
  const [hovered, setHovered] = useState(false)
  const [fading, setFading] = useState<Set<string>>(new Set())
  // When each card appeared (or was updated, or the pause ended)
  const since = useRef(new Map<string, { at: number; version?: number }>())

  useEffect(() => {
    const root = document.documentElement
    const enter = () => setHovered(true)
    const leave = () => setHovered(false)
    root.addEventListener('mouseenter', enter)
    root.addEventListener('mouseleave', leave)
    return () => {
      root.removeEventListener('mouseenter', enter)
      root.removeEventListener('mouseleave', leave)
    }
  }, [])

  const paused = hovered || reading
  useEffect(() => {
    const seconds = loadBackground().emailFade
    const now = Date.now()
    const restarted = new Set<string>() // gone or updated
    for (const [key, seen] of since.current) {
      const card = mails.find((mail) => mail.key === key)
      if (card && card.version === seen.version) continue
      since.current.delete(key)
      restarted.add(key)
    }
    // Gone or updated cards aren't fading any more: one coming back or updated (a phone chat's
    // new message) shows again
    setFading((keys) => {
      const kept = new Set([...keys].filter((key) => !restarted.has(key) && mails.some((mail) => mail.key === key)))
      return kept.size === keys.size ? keys : kept
    })
    if (paused) {
      since.current.clear() // the delay starts again once the pause ends
      setFading(new Set())
      return
    }
    // Also the timers that end a fade: a mouse arriving during it brings the card back
    const timers: ReturnType<typeof setTimeout>[] = []
    for (const mail of mails.filter((m) => !m.opened)) {
      const wait = mail.fadeAfter ?? seconds
      if (!wait) continue
      if (!since.current.has(mail.key)) since.current.set(mail.key, { at: now, version: mail.version })
      const left = since.current.get(mail.key)!.at + wait * 1000 - now
      timers.push(setTimeout(() => {
        setFading((keys) => new Set(keys).add(mail.key))
        const out = loadAppearance().animations ? FADE_OUT_MS : 0
        const clipAt = clipAtOf(mail.key)
        if (clipAt !== null) {
          timers.push(setTimeout(() => closeClipNote(clipAt), out))
          return
        }
        const receivedId = receivedIdOf(mail.key)
        if (receivedId !== null) {
          timers.push(setTimeout(() => fadeReceived(receivedId), out))
          return
        }
        const fileId = virusTotalIdOf(mail.key)
        if (fileId !== null) {
          timers.push(setTimeout(() => closeVirusTotalCard(fileId), out))
          return
        }
        if (mail.key.startsWith(phoneFadeKey(''))) {
          timers.push(setTimeout(() => closePhonePopped([mail.key.slice(phoneFadeKey('').length)]), out))
          return
        }
        const message = mail.key === LOW_ALERT_ID ? { id: mail.key, action: 'battery-done' as const }
          : mail.key === FILTER_ALERT_ID ? { id: mail.key, action: 'filter-done' as const }
          : queuedAtOf(mail.key) ? { id: queuedAtOf(mail.key)!, action: 'queued-done' as const }
          : mail.key.startsWith(videoFadeKey('')) ? { id: mail.key.slice(videoFadeKey('').length), action: 'video-close' as const }
          : { id: mail.key, action: 'mail-fade' as const }
        timers.push(setTimeout(() => sendFromPopup(message), out))
      }, Math.max(left, 0)))
    }
    return () => timers.forEach(clearTimeout)
  }, [mails, paused])

  return { fading, paused }
}

// One of the two pop-ups crashed: a message in its place, with a ✕ as it stays over every window.
// Closed, it opens again with the next alert.
export function PopupCrash({ crash, of }: { crash: Crash; of: ScreenFor }) {
  useLanguage()
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const observer = new ResizeObserver(() => {
      const height = Math.ceil(box.getBoundingClientRect().height)
      if (height) fitWhole(of, { width: POPUP_WIDTH, height }).catch(console.error)
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [of])
  return (
    <div ref={boxRef} className="reminder-popup crash-popup">
      <CloseButton onClick={() => void getCurrentWindow().destroy().catch(console.error)} />
      <CrashCard crash={crash} />
    </div>
  )
}

export default ReminderPopup
