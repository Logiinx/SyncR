import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { lowerFirst, plural, t } from './i18n'
import { RefreshCw, Unplug } from 'lucide-react'
import { startAutoSync, stopAutoSync, syncByUser } from './autoSync'
import { currentZoom } from './appearance'
import ContextMenu from './ContextMenu'
import { dropOldKey, forgetForeignKey } from './crypto'
import Dialog from './Dialog'
import { finishConnect, isDropboxReturn } from './dropbox'
import { finishConnect as finishGoogleConnect } from './google'
import { onAppSignIn } from './signIn'
import { finishGmailConnect } from './gmail'
import type { MessageKind, Notice } from './notice'
import PassphraseDialog from './PassphraseDialog'
import type { SyncResult } from './sync'
import { Cloud, Padlock, Ring } from './syncCloud'
import { connectDropbox, disconnectQuestion, setSignInError, useSync } from './useSync'
import { ageText } from './dates'
import { MessageIcon } from './UndoMessage'
import { isPcApp } from './platform'

// "2 sent · 1 received · 1 conflict copy" (shown after a cloud)
function describe(r: SyncResult) {
  const parts = [
    r.uploaded && plural(r.uploaded, '{n} sent|one', '{n} sent'),
    r.downloaded && plural(r.downloaded, '{n} received|one', '{n} received'),
    r.deleted && plural(r.deleted, '{n} deleted|one', '{n} deleted'),
    r.conflicts && plural(r.conflicts, '{n} conflict copy', '{n} conflict copies'),
    r.unreadable && plural(r.unreadable, '{n} unreadable in Dropbox (skipped)|one', '{n} unreadable in Dropbox (skipped)'),
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : t('Up to date')
}

// A short message under the button: a sync the user started, a sign-in's result, a notice (notice.ts)
interface Message {
  text: string
  kind: MessageKind
  place: { right: number; top: number }
  leaving: boolean // fading out
}

// Right-aligned under the button (screen pixels ÷ zoom = page pixels)
function placeUnder(button: HTMLElement) {
  const rect = button.getBoundingClientRect()
  const zoom = currentZoom()
  return { right: (window.innerWidth - rect.right) / zoom, top: rect.bottom / zoom + 6 }
}

// Cloud button in the title bar, left of the window controls. Also the sync indicator.
// Not connected: click to connect Dropbox. Connected but locked (no passphrase on this
// device yet): shows a lock, click to enter the passphrase. Unlocked: click = sync now,
// right-click (long press on a phone) = menu.
// "just now", "5 min ago", "3 h ago", "yesterday", "3 days ago" (a clock set back since: "just now")
const timeAgo = (time: number) => lowerFirst(ageText(time) ?? t('just now'))

function SyncButton() {
  const { connected, unlocked, locked, status, errorMessage, lastSuccessAt, signInError } = useSync()
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const [askPassphrase, setAskPassphrase] = useState(false)
  const [askDisconnect, setAskDisconnect] = useState(false)
  const [keyMoved, setKeyMoved] = useState(false) // the app's old sync key was removed (crypto.ts, dropOldKey)
  const [message, setMessage] = useState<Message | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // Hover info under the button (mouse only: phones can't hover)
  const [hover, setHover] = useState<{ right: number; top: number } | null>(null)
  const hoverTimer = useRef<number | undefined>(undefined)
  const [, setTick] = useState(0)

  // While the hover info is open, "2 min ago" keeps counting
  useEffect(() => {
    if (!hover) return
    const timer = window.setInterval(() => setTick((n) => n + 1), 30_000)
    return () => window.clearInterval(timer)
  }, [hover])

  function onMouseEnter(e: React.MouseEvent) {
    if (!matchMedia('(hover: hover)').matches) return
    const place = placeUnder(e.currentTarget as HTMLElement)
    hoverTimer.current = window.setTimeout(() => setHover(place), 400)
  }

  function hideHover() {
    window.clearTimeout(hoverTimer.current)
    setHover(null)
  }

  function showMessage(text: string, kind: MessageKind) {
    if (buttonRef.current) setMessage({ text, kind, place: placeUnder(buttonRef.current), leaving: false })
  }

  // What worked fades out after 3 s (the others, e.g. errors, are longer to read: 5 s)
  const messageKey = message && !message.leaving ? message : null
  useEffect(() => {
    if (!messageKey) return
    const fadeOut = window.setTimeout(
      () => setMessage((m) => m && { ...m, leaving: true }),
      messageKey.kind === 'synced' || messageKey.kind === 'done' ? 3000 : 5000,
    )
    return () => window.clearTimeout(fadeOut)
  }, [messageKey])

  useEffect(() => {
    const onAskPassphrase = () => setAskPassphrase(true) // Settings → Sync
    const onNotice = (e: Event) => {
      const { text, kind } = (e as CustomEvent<Notice>).detail
      showMessage(text, kind)
    }
    window.addEventListener('ask-passphrase', onAskPassphrase)
    window.addEventListener('sync-notice', onNotice)
    dropOldKey().then((dropped) => {
      if (!dropped) return
      setKeyMoved(true)
      setAskPassphrase(true)
    })

    // Just came back from the Dropbox sign-in: ask for the passphrase right away.
    // `params`: an answer the Android app got through a link (signIn.ts), else the address.
    const finishSignIns = (params?: URLSearchParams) => {
      const justConnected = isDropboxReturn(params)
      finishConnect(params, forgetForeignKey)
        .then((error) => {
          setSignInError(error)
          if (justConnected && !error) setAskPassphrase(true) // (shows if there's no key here yet)
        })
        .catch((e) => setSignInError(String(e)))
      // Just came back from Google Calendar's or a Gmail account's sign-in (Settings): its
      // result shows here too. Gmail is PC only (it signs in through Windows' browser).
      const others = params ? [() => finishGoogleConnect(params)] : [finishGoogleConnect, finishGmailConnect]
      for (const finish of others) {
        finish()
          .then((result) => result && showMessage(result.text, result.ok ? 'done' : 'error'))
          .catch((e) => showMessage(e instanceof Error ? e.message : String(e), 'error'))
      }
    }
    finishSignIns()
    const stopAppSignIns = onAppSignIn(finishSignIns)

    return () => {
      window.removeEventListener('ask-passphrase', onAskPassphrase)
      window.removeEventListener('sync-notice', onNotice)
      stopAppSignIns()
    }
  }, [])

  // Sync runs by itself while connected and unlocked
  useEffect(() => {
    if (!connected || !unlocked) return
    startAutoSync()
    return stopAutoSync
  }, [connected, unlocked])

  async function onClick() {
    hideHover()
    setSignInError(null)
    if (!connected) connectDropbox()
    else if (!unlocked) setAskPassphrase(true)
    else {
      const result = await syncByUser()
      if (result) showMessage(describe(result), 'synced')
    }
  }

  function onRightClick(e: React.MouseEvent) {
    e.preventDefault()
    hideHover()
    if (!connected) return
    const rect = e.currentTarget.getBoundingClientRect()
    // Right-aligned under the button. 170 = menu width in page pixels, × zoom for screen pixels
    setMenu({ x: rect.right - 170 * currentZoom(), y: rect.bottom })
  }

  const ago = lastSuccessAt ? timeAgo(lastSuccessAt) : null
  // Hover info: what's going on, then a dim hint about what a click does
  const [info, hint] = signInError
    ? [t('Dropbox sign-in failed: {error}', { error: signInError }), t('Click to try again')]
    : !connected
      ? [t('Dropbox not connected'), t('Click to connect')]
      : locked
        ? [t('Passphrase needed'), t('Click to enter it')]
        : (
            {
              off: [t('Dropbox connected'), ''],
              synced: [ago ? `${t('Synced')} · ${ago}` : t('Synced'), ''],
              syncing: [t('Syncing…'), ''],
              pending: [t('Changes waiting to sync'), ''],
              offline: [ago ? `${t('Offline')} · ${t('last synced {when}', { when: ago })}` : t('Offline'), t('Changes will sync when you’re back online')],
              error: [t('Sync error: {error}', { error: errorMessage ?? '' }), t('Retrying every minute. Click to try now.')],
            } as const
          )[status]

  return (
    <>
      <button
        ref={buttonRef}
        // The status ("synced", "error", …) is also a class, for the colors
        className={`sync-button${connected ? ' connected' : ''} ${status}`}
        onClick={onClick}
        onContextMenu={onRightClick}
        onMouseEnter={onMouseEnter}
        onMouseLeave={hideHover}
        aria-label={info}
      >
        <svg viewBox="0 0 24 24">
          <Cloud />
          {/* Status in the corner: a colored dot (green synced, blue waiting, red error), a turning
              ring while syncing, an empty dot offline, an orange padlock when locked */}
          {signInError && !connected && <circle className="badge error" cx="19" cy="18" r="3.75" />}
          {locked && <Padlock />}
          {!locked && connected && ['synced', 'pending', 'error', 'offline'].includes(status) && (
            <circle className={`badge ${status}`} cx="19" cy="18" r={status === 'offline' ? 3.25 : 3.75} />
          )}
          {!locked && connected && status === 'syncing' && <Ring />}
        </svg>
      </button>
      {hover && !menu && !message && (
        <div className="sync-info" style={hover}>
          <div>{info}</div>
          <div className="sync-info-hint">{hint || t('Click to sync · right-click for more')}</div>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: t('Sync now'),
              icon: RefreshCw,
              disabled: !unlocked,
              hint: unlocked ? undefined : t('Enter your passphrase first'),
              onClick,
            },
            { label: t('Disconnect Dropbox…'), icon: Unplug, danger: true, onClick: () => setAskDisconnect(true) },
          ]}
        />
      )}
      {message && (
        <div
          className={message.leaving ? 'undo-message sync-message leaving' : 'undo-message sync-message'}
          role={message.kind === 'error' ? 'alert' : undefined}
          style={message.place}
          // Its width, for its slide in (index.css, message-in)
          ref={(el) => el?.style.setProperty('--width', `${el.offsetWidth}px`)}
          onAnimationEnd={() => message.leaving && setMessage(null)}
        >
          <MessageIcon kind={message.kind} />
          <span className="undo-message-text">{message.text}</span>
        </div>
      )}
      {askDisconnect && <Dialog request={disconnectQuestion()} onClose={() => setAskDisconnect(false)} />}
      {/* On the page itself: over Settings when it's open (Settings → Sync asks for it, or an Android
          sign-in just came back to it) */}
      {askPassphrase && locked && createPortal(
        <PassphraseDialog
          note={keyMoved ? (isPcApp() ? t('SyncR now keeps the sync key encrypted by Windows. Enter your passphrase once to set it up.') : t('SyncR now keeps the sync key encrypted by Android. Enter your passphrase once to set it up.')) : undefined}
          onClose={() => setAskPassphrase(false)}
        />,
        document.body,
      )}
    </>
  )
}

export default SyncButton
