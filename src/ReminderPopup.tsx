import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useLanguage } from './i18n'
import { LogicalSize } from '@tauri-apps/api/dpi'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { loadBackground, onBackgroundChange, type ScreenFor } from './desktop'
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
import { EASE_CLOSE, EASE_OPEN, TIMING } from './animations'
import {
  POPUP_WIDTH,
  popupPlacer,
  READER_WIDTH,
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
import { isPcApp } from './platform'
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
// for new ones, sizes the window to fit them, and sends button clicks to the main window.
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
  const listRef = useRef<HTMLDivElement>(null) // SyncR's own box (the reader opens in it)
  const stackRef = useRef<HTMLDivElement>(null) // both boxes: the window's size

  // Each new mail's text is downloaded as soon as its card shows (memory only, mailPrefetch.ts)
  useEffect(() => prefetchMails(mails), [mails])

  // An email open to read: first prepared unseen at the reader's size (its text, dark colors,
  // its width measured), the cards staying as they are (a spinner on the card if it takes a
  // moment). Then the window grows once, straight to its final size: READER_WIDTH or wider for
  // a wide email (up to 90% of the screen's width), 80% of the screen's height. Until Back,
  // Done or Mark as unread. Reminders that come due meanwhile show above it.
  const [openKey, setOpenKey] = useState<string | null>(null) // being prepared or read
  const [readerSize, setReaderSize] = useState<Size | null>(null) // set once ready: reading
  const open = mails.find((mail) => mail.key === openKey)
  const reading = readerSize ? open : undefined
  const preparing = !!open && !readerSize
  const readingRef = useRef(false)
  readingRef.current = reading !== undefined
  const readerSizeRef = useRef(readerSize)
  readerSizeRef.current = readerSize
  const cardsSize = useRef<Size | null>(null) // the window's size before the email opened
  const stageSize = useRef<Size>({ width: READER_WIDTH, height: 600 }) // where it's prepared
  const maxReaderWidth = useRef(READER_WIDTH)

  async function read(alert: MailAlert) {
    if (readerSizeRef.current) return
    const list = stackRef.current
    if (isPcApp()) {
      const win = getCurrentWindow()
      cardsSize.current = (await win.innerSize()).toLogical(await win.scaleFactor())
    } else if (list) {
      cardsSize.current = { width: list.offsetWidth, height: list.offsetHeight } // browser test
    }
    const { maxHeight, maxWidth } = isPcApp()
      ? (await popupPlacer())(0)
      : { maxHeight: window.innerHeight, maxWidth: window.innerWidth }
    stageSize.current = { width: READER_WIDTH, height: Math.round(maxHeight * 0.8) }
    maxReaderWidth.current = Math.max(READER_WIDTH, Math.round(maxWidth * 0.9))
    setOpenKey(alert.key)
    if (!alert.opened) sendFromPopup({ id: alert.key, action: 'mail-opened' }) // marks it read
  }

  // The prepared email is ready, `extra` pixels wider than the reader: the window grows to show
  // it (fit below), wider by what's allowed. Returns the pixels given.
  function onReaderReady(extra: number) {
    const { width, height } = stageSize.current
    const wider = Math.min(width + Math.ceil(extra), maxReaderWidth.current)
    setReaderSize({ width: wider, height })
    return wider - width
  }

  // Locked while an email is open: back to the cards at once
  useEffect(() => {
    if (!locked) return
    setOpenKey(null)
    setReaderSize(null)
  }, [locked])

  // The open email's card went (Mail or its account turned off): back to the cards, or no other
  // email could be opened
  useEffect(() => {
    if (openKey === null || open) return
    setOpenKey(null)
    setReaderSize(null)
  }, [openKey, open])

  // A spinner on the card, only if preparing takes a moment (not downloaded yet)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!preparing) return
    const timer = window.setTimeout(() => setSlow(true), 150)
    return () => window.clearTimeout(timer)
  }, [preparing, openKey])

  // Back, Done, Mark as unread: the reader shrinks back to the cards' size in its corner, the
  // window gets small again, then the cards come back (and `then`, e.g. the button's action)
  async function closeReader(then?: () => void) {
    const list = listRef.current
    const from = readerSizeRef.current
    if (list && from && cardsSize.current && loadAppearance().animations) {
      await list.animate(
        [{ clipPath: FULL_CLIP }, { clipPath: cornerClip(cardsSize.current, from) }],
        { duration: TIMING.closeBig, easing: EASE_CLOSE, fill: 'forwards' },
      ).finished
      await placeWindow(cardsSize.current) // so the cards don't show in a corner of the big window
    }
    setOpenKey(null)
    setReaderSize(null)
    then?.()
  }

  // Fit the window to the cards (at most the screen's height) and keep it in its corner. Also
  // when the screen or corner is changed in Settings (main window, same storage), and when an
  // email opens or closes. One fit at a time (they're asynchronous).
  const refitRef = useRef(() => {})
  useEffect(() => {
    const list = listRef.current
    const stack = stackRef.current
    if (!list || !stack) return
    let queue = Promise.resolve()
    const fit = async () => {
      const place = await popupPlacer()
      const reader = readingRef.current ? readerSizeRef.current : null
      const height = reader?.height ?? Math.min(Math.ceil(stack.getBoundingClientRect().height), place(0).maxHeight)
      if (height === 0) return
      await placeWindow({ width: reader?.width ?? POPUP_WIDTH, height }, place)
      // Opening an email: it was drawn cut to the cards' size (below); now that the window is
      // big (see-through around it), it opens up smoothly from its corner
      const from = list.dataset.growFrom
      if (reader && from) {
        delete list.dataset.growFrom
        list.style.clipPath = ''
        list.animate([{ clipPath: from }, { clipPath: FULL_CLIP }], {
          duration: TIMING.openBig,
          easing: EASE_OPEN,
        })
      }
    }
    const refit = () => {
      queue = queue.then(fit).catch((error) => console.error(error))
    }
    refitRef.current = refit
    const observer = new ResizeObserver(refit)
    observer.observe(stack)
    const stop = onBackgroundChange(refit)
    return () => {
      observer.disconnect()
      stop()
    }
  }, [])
  // The first frame of an open email: cut to the cards' size, so nothing jumps before the
  // window has grown (fit above). Closed: no cut left.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    if (reading && readerSize && cardsSize.current && loadAppearance().animations) {
      list.dataset.growFrom = cornerClip(cardsSize.current, readerSize)
      list.style.clipPath = list.dataset.growFrom
    } else if (!reading) {
      list.getAnimations().forEach((animation) => animation.cancel())
      delete list.dataset.growFrom
      list.style.clipPath = ''
    }
  }, [reading !== undefined]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    refitRef.current()
  }, [reading !== undefined])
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
  // Separate cards with see-through gaps (mockup notifications.html, E): SyncR's own, then the
  // phone's, as in the phone's own window. A list with no cards isn't drawn (index.css).
  return (
    <>
    <div ref={stackRef} className={locked ? 'popup-stack popup-locked' : 'popup-stack'}>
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
    <div
      ref={listRef}
      className={`reminder-popup${reading ? ' reading' : ''}`}
      style={reading && readerSize ? readerStyle(readerSize) : undefined}
      role="alert"
    >
      {/* The phone is ringing: above everything, also while an email is read */}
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
      {!reading && <VirusTotalCards cards={virusTotal} fading={fading} />}
      {!reading && (
        <MailCards
          alerts={mails}
          fading={fading}
          loadingKey={preparing && slow ? openKey : null}
          onAction={mailAction}
          onRead={read}
        />
      )}
      {!reading && <VideoCards shown={videos} fading={fading} onAction={(alert, action) => sendFromPopup({ id: alert.id, action })} />}
      {!reading && queued && (
        <QueuedCard
          note={queued}
          fading={fading.has(queuedFadeKey(queued.at))}
          paused={paused}
          onOpen={() => sendFromPopup({ id: String(queued.at), action: 'queued-open' })}
          onWatch={() => sendFromPopup({ id: String(queued.at), action: 'queued-watch' })}
          onClose={() => sendFromPopup({ id: String(queued.at), action: 'queued-done' })}
        />
      )}
      {/* The same reader while prepared (unseen, at its size) and read: kept in one place, so
          the mail isn't loaded again when it shows */}
      {open && (
        <div style={reading ? { display: 'contents' } : stageStyle(stageSize.current)}>
          <MailReader
            fitWidth
            loadBody={loadMailBody}
            onReady={onReaderReady}
            alert={open}
            onAction={(action) => closeReader(() => mailAction(open, action))}
            onBack={() => closeReader()}
          />
        </div>
      )}
    </div>
    {!reading && (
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
    )}
    </div>
    {/* A picture clicked in the email, full size over the whole pop-up (outside its clip) */}
    {!locked && <ImageViewer />}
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
// without fading); placed once, then only sized, so it stays where it's dragged.
export function PhonePopup() {
  useLanguage()
  const phone = usePhonePopped()
  const clip = useClipNote()
  const received = useReceived()
  const moving = usePhoneMoving()
  const locked = useLocked() && !moving // the frame to drag has no words
  const listRef = useRef<HTMLDivElement>(null)
  const movingRef = useRef(moving)
  const placedRef = useRef(false) // moving: placed already
  const refitRef = useRef(() => {})
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    let queue = Promise.resolve()
    const fit = async () => {
      const place = await popupPlacer('phone')
      const height = Math.min(Math.ceil(list.getBoundingClientRect().height), place(0).maxHeight)
      if (height <= 0) return
      if (movingRef.current && placedRef.current) return getCurrentWindow().setSize(new LogicalSize(POPUP_WIDTH, height))
      await placeWindow({ width: POPUP_WIDTH, height }, place)
      placedRef.current = movingRef.current
    }
    const refit = () => {
      queue = queue.then(fit).catch((error) => console.error(error))
    }
    refitRef.current = refit
    const observer = new ResizeObserver(refit)
    observer.observe(list)
    const stop = onBackgroundChange(refit)
    return () => {
      observer.disconnect()
      stop()
    }
  }, [])
  useEffect(() => {
    movingRef.current = moving
    placedRef.current = false
    refitRef.current()
    if (!moving) return
    // Takes the keyboard (the user asked for it in Settings), for Esc
    void getCurrentWindow().setFocus().catch((error) => console.error(error))
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPhoneMoving(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moving])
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

// Opening and closing an email: the window is see-through (popupWindow.ts), so it changes size
// at once and only what's drawn moves: a cut (clip-path) that grows from the cards' size in the
// pop-up's corner to the whole reader, or back (no scaling: the text stays sharp). Smooth,
// unlike resizing the window in steps. Timings: animations.ts.
type Size = { width: number; height: number }
const RADIUS = 8 // px, the pop-up's corners (index.css, .reminder-popup)
const FULL_CLIP = `inset(0px 0px 0px 0px round ${RADIUS}px)`

// The part of the big size that the small one covers, in the pop-up's corner
function cornerClip(small: Size, big: Size) {
  const { popupCorner } = loadBackground()
  const dx = Math.max(0, big.width - small.width)
  const dy = Math.max(0, big.height - small.height)
  const top = popupCorner.startsWith('top') ? 0 : dy
  const left = popupCorner.endsWith('left') ? 0 : dx
  return `inset(${top}px ${dx - left}px ${dy - top}px ${left}px round ${RADIUS}px)`
}

// The reader's box: its full size, held in the pop-up's corner (also while the window is
// still small)
function readerStyle({ width, height }: Size): CSSProperties {
  const { popupCorner } = loadBackground()
  return {
    position: 'fixed',
    width,
    height,
    [popupCorner.startsWith('top') ? 'top' : 'bottom']: 0,
    [popupCorner.endsWith('left') ? 'left' : 'right']: 0,
  }
}

// Where an email is prepared: the reader's size and layout (like .reminder-popup.reading, with
// its border), out of the way and invisible
function stageStyle({ width, height }: Size): CSSProperties {
  return {
    position: 'fixed',
    top: 0,
    left: 0,
    width,
    height,
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    border: '1px solid transparent',
    visibility: 'hidden',
    pointerEvents: 'none',
  }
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
      if (height) popupPlacer(of).then((place) => placeWindow({ width: POPUP_WIDTH, height }, place)).catch(console.error)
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

// Size first (in the scale of the screen it's on now), then the place for that height. Moving
// to a screen with another scale makes Windows rescale it to the same logical size.
async function placeWindow({ width, height }: Size, place?: Awaited<ReturnType<typeof popupPlacer>>) {
  const win = getCurrentWindow()
  await win.setSize(new LogicalSize(width, height))
  await win.setPosition((place ?? (await popupPlacer()))(height, width).position)
}

export default ReminderPopup
