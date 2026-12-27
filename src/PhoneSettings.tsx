import { useEffect, useRef, useState } from 'react'
import { ChevronRight, EllipsisVertical } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { withIcon } from './richText'
import Spinner from './Spinner'
import ErrorBox, { ErrorLine, FieldError } from './ErrorBox'
import Window from './Window'
import { Column, Columns, SettingRow } from './SettingsCard'
import { decimal, lowerFirst, plural, t } from './i18n'
import { clockTime, lineTime, nearDay, shortDate } from './dates'
import { forgetPairing, ping, savePairing, useLink, usePairing, type LinkState, type Pairing } from './phoneLink'
import { PhonePopupPlace } from './PopupPlaceSettings'
import { PhoneAppsSettings } from './PhoneAppsSettings'
import { pickOnPhone, pickSaveFolder, saveFolder, sendToOn, setSendTo, useSends } from './phoneFiles'
import { PhoneSends } from './PhoneSends'
import { shortFolder } from './phoneReceived'
import type { Background } from './desktop'
import { videoClock } from './videoPositions'

// Settings → Phone (PC) and Settings → PC (phone): pair the two apps with a 6-digit code, or
// forget the pairing (phoneLink.ts; mockup .claude/mockups/phone-pairing.html, 1A and 2A). The PC
// shows the code inside its section; the phone finds the PC on the Wi-Fi and takes the code in a
// window opened in place of Settings (PcPairWindow). Once paired, both show the link's status
// and a Ping row (LinkRows).

type ShownCode = { code: string; until: number; renewed: boolean }

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`

// The time left, "4:59"
const timeLeft = (ms: number) => videoClock(Math.max(0, Math.ceil(ms / 1000)))

// The PC: Pair… shows a code (the port opens) until the phone pairs, the code runs out, Cancel or
// Settings closes. 3 wrong tries: a new code; 3 codes used up: pairing stops. Once paired: where
// the phone's notifications (PhoneAppsSettings.tsx), where its pop-up shows (PopupPlaceSettings.tsx)
// and its files (PhoneFilesRows).
export function PhoneSection({ background, onBackground }: {
  background: Background
  onBackground: (change: Partial<Background>) => void
}) {
  const pairing = usePairing()
  const [shown, setShown] = useState<ShownCode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now)
  const showing = useRef(false)
  showing.current = shown !== null
  const open = useRef(true)
  const asking = useRef(false) // a second click would make another code

  useEffect(() => {
    open.current = true
    const stops = [
      listen<{ code: string; seconds: number }>('phone-pair-code', ({ payload }) =>
        setShown({ code: payload.code, until: Date.now() + payload.seconds * 1000, renewed: true }),
      ),
      listen('phone-pair-ended', () => {
        void invoke('phone_pair_cancel') // the port closes if not paired
        setShown(null)
        setError(t('Wrong code too many times. Click Pair… for a new code.'))
      }),
      listen('phone-paired', () => setShown(null)),
    ]
    return () => {
      open.current = false
      for (const stop of stops) void stop.then((unlisten) => unlisten())
      // Settings closed (or another section) while the code showed: no more code
      if (showing.current) void invoke('phone_pair_cancel')
    }
  }, [])

  // The countdown; at 0 the code goes
  useEffect(() => {
    if (!shown) return
    const timer = setInterval(() => {
      setNow(Date.now())
      if (Date.now() < shown.until) return
      void invoke('phone_pair_cancel')
      setShown(null)
      setError(t('The code expired. Click Pair… for a new one.'))
    }, 1000)
    return () => clearInterval(timer)
  }, [shown])

  async function pair() {
    if (asking.current) return
    asking.current = true
    setError(null)
    try {
      const code = await invoke<{ code: string; seconds: number }>('phone_pair_start')
      if (!open.current) return void invoke('phone_pair_cancel') // Settings closed meanwhile
      setNow(Date.now())
      setShown({ code: code.code, until: Date.now() + code.seconds * 1000, renewed: false })
    } catch (e) {
      setError(e === 'port' ? t('Another SyncR on this PC is using the connection. Close it, then try again.') : String(e))
    } finally {
      asking.current = false
    }
  }

  function cancel() {
    void invoke('phone_pair_cancel')
    setShown(null)
  }

  if (shown) {
    return (
      <>
        <div className="pair-code">
          <span className="pair-code-hint">{t('On the phone: SyncR → Settings → PC → Pair…, then type:')}</span>
          <span className="pair-code-digits">{spaced(shown.code)}</span>
          {shown.renewed ? (
            <span className="pair-code-hint"><ErrorLine>{t('Wrong code 3 times: here’s a new one')}</ErrorLine></span>
          ) : (
            <span className="pair-code-hint">
              {t('Waiting for the phone… · code valid {time}', { time: timeLeft(shown.until - now) })}
            </span>
          )}
        </div>
        <SettingRow label={<span className="setting-value">{t('Your firewall may ask once: allow SyncR')}</span>}>
          <button className="setting-button" onClick={cancel}>
            {t('Cancel')}
          </button>
        </SettingRow>
      </>
    )
  }
  return (
    <>
      <LinkRows
        pairing={pairing}
        name={t('Phone')}
        about={t('Connects this PC to SyncR on your Android phone, when both are on the same Wi-Fi.')}
        onPair={() => void pair()}
      />
      {error && <p className="settings-error"><ErrorLine>{error}</ErrorLine></p>}
      {pairing && (
        <Columns>
          <Column />
          <h4 className="settings-card-sub">{t('Pop-up')}</h4>
          <PhonePopupPlace background={background} onChange={onBackground} />
          <h4 className="settings-card-sub">{t('Files')}</h4>
          <PhoneFilesRows phone={pairing.name} />
          <Column />
          {/* Last: the app list can be long */}
          <h4 className="settings-card-sub">{t('Notifications')}</h4>
          <PhoneAppsSettings />
        </Columns>
      )}
    </>
  )
}

// Settings → Phone → Files (phoneFiles.ts): the folder the phone's files are saved in (Downloads\SyncR
// by default, this PC only) and the switch for "<phone> (SyncR)" in Explorer's Send to menu (off
// by default; it goes when the pairing is forgotten).
function PhoneFilesRows({ phone }: { phone: string }) {
  const [folder, setFolder] = useState<string | null>(null)
  const [sendTo, setSendToShown] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void saveFolder().then(setFolder).catch((e) => setError(String(e)))
    void sendToOn().then(setSendToShown).catch(() => setSendToShown(false))
  }, [])

  async function change() {
    setError(null)
    try {
      const used = await pickSaveFolder()
      if (used) setFolder(used)
    } catch (e) {
      setError(String(e))
    }
  }

  async function flip(on: boolean) {
    setError(null)
    setSendToShown(on)
    try {
      await setSendTo(on ? phone : null)
    } catch (e) {
      setSendToShown(!on)
      setError(t('Couldn’t change Explorer’s Send to menu: {error}', { error: String(e) }))
    }
  }

  return (
    <>
      <SettingRow label={t('Save received files in')} desc={<span title={folder ?? undefined}>{folder ? shortFolder(folder) : '…'}</span>}>
        <button className="setting-button" onClick={() => void change()}>
          {t('Change…')}
        </button>
      </SettingRow>
      <SettingRow
        label={t('Add to Explorer’s Send to menu')}
        desc={t('Right-click → Send to → {name}', { name: `${phone} (SyncR)` /* i18n-ok: the shortcut's name */ })}
        about={t('Sends files and folders from Explorer to the phone. On Windows 11 it’s under Show more options (or Shift + right-click). Works with SyncR in the tray, and opens it when it’s closed.')}
      >
        <input type="checkbox" checked={sendTo ?? false} disabled={sendTo === null} onChange={(e) => void flip(e.target.checked)} />
      </SettingRow>
      {error && <p className="settings-error"><ErrorLine>{error}</ErrorLine></p>}
    </>
  )
}

// The phone: Pair… opens PcPairWindow (onPair), in place of Settings. Once paired: the
// notifications on the PC (PcNoticeRows) and sending files (PcFilesRows).
export function PcSection({ onPair }: { onPair: () => void }) {
  const pairing = usePairing()
  return (
    <>
      <LinkRows
        pairing={pairing}
        name={t('PC')}
        about={t('Connects this phone to SyncR on your PC, when both are on the same Wi-Fi.')}
        onPair={onPair}
      />
      {pairing && (
        <>
          <PcNoticeRows />
          <h4 className="settings-card-sub">{t('Files')}</h4>
          <PcFilesRows />
        </>
      )}
    </>
  )
}

// Settings → PC → Files (mockup phone-files-settings.html 1B + 2B): Android's file or folder
// picker, grayed while not connected (like the PC's upload arrow), then a row per send, the PC's
// look (PhoneSends.tsx). The PC saves them in the folder picked in its Settings → Phone.
function PcFilesRows() {
  const link = useLink()
  const sends = useSends()
  return (
    <>
      <SettingRow label={t('Send files to the PC')} desc={t('Saved in the folder chosen on the PC')}>
        <button className="setting-button" disabled={!link.connected} onClick={() => pickOnPhone(false)}>
          {t('Choose…')}
        </button>
      </SettingRow>
      <SettingRow label={t('Send a folder to the PC')}>
        <button className="setting-button" disabled={!link.connected} onClick={() => pickOnPhone(true)}>
          {t('Choose…')}
        </button>
      </SettingRow>
      {sends.length > 0 && (
        <div className="pc-sends">
          <PhoneSends rows={sends} />
        </div>
      )}
    </>
  )
}

type NoticeState = { access: boolean; battery: boolean; alerts: boolean }

// The phone's first-time steps for its notifications on the PC (mockup phone-notifications.html
// 4): notification access off = Turn on + the steps (Android 13+ may gray the switch for an app
// installed from a file: "Allow restricted settings" in App info first); on = Turn off (Android
// lets only its own page remove the access) and, while Android may still stop SyncR in the
// background, a note to set the battery to Unrestricted. Read again when SyncR shows again (back
// from Android's settings). The apps are picked on the PC. Notifications not allowed: a note that
// links from the PC go into the clipboard (PhoneClipboard.kt), with Android's question.
function PcNoticeRows() {
  const [state, setState] = useState<NoticeState | null>(null)
  const live = useRef(true)

  const read = () =>
    void invoke<NoticeState>('phone_notification_state')
      .then((read) => live.current && setState(read))
      .catch((error) => console.error('Notification access unknown', error))

  useEffect(() => {
    live.current = true
    const back = () => document.visibilityState === 'visible' && read()
    read()
    document.addEventListener('visibilitychange', back)
    return () => {
      live.current = false
      document.removeEventListener('visibilitychange', back)
    }
  }, [])

  if (!state) return null
  // Read again once done: Android's notification question doesn't hide the page
  const open = (page: 'access' | 'battery' | 'app' | 'alerts') =>
    void invoke('phone_open_page', { page })
      .then(read)
      .catch((error) => console.error('Android settings not opened', error))
  return (
    <>
      <SettingRow
        label={t('Notifications on the PC')}
        status={state.access ? { ok: true, text: t('On · pick the apps on the PC') } : { ok: false, text: t('Needs notification access') }}
      >
        <button className="setting-button" onClick={() => open('access')}>
          {state.access ? t('Turn off') : t('Turn on')}
        </button>
      </SettingRow>
      {!state.access && (
        <ol className="pc-notice-steps">
          <li>{t('Tap Turn on, then the switch next to SyncR.')}</li>
          <li>
            {withIcon(
              t('If it’s grayed (“Restricted setting”): in App info, {menu} → Allow restricted settings, then step 1 again.'),
              'menu',
              <EllipsisVertical size={13} aria-label={t('More')} />,
            )}{' '}
            <button className="text-link" onClick={() => open('app')}>
              {t('Open App info')}
            </button>
          </li>
          <li>
            {t('Set Battery to Unrestricted, so the connection stays while SyncR is closed.')}{' '}
            {!state.battery && (
              <button className="text-link" onClick={() => open('battery')}>
                {t('Set it')}
              </button>
            )}
          </li>
        </ol>
      )}
      {state.access && !state.battery && (
        <p className="pc-notice-warn">
          {t('Battery is optimized: Android may cut the connection while SyncR is closed.')}{' '}
          <button className="text-link" onClick={() => open('battery')}>
            {t('Set to Unrestricted')}
          </button>
        </p>
      )}
      {!state.alerts && (
        <p className="pc-notice-warn">
          {t('Notifications are off: links from the PC go into the clipboard while SyncR is closed, and files come and go without a notice.')}{' '}
          <button className="text-link" onClick={() => open('alerts')}>
            {t('Allow notifications')}
          </button>
        </p>
      )}
    </>
  )
}

// "Connected" (green), "Not connected · last seen 14:32" ("yesterday, 14:32", then the date), "Not paired",
// "Not paired · forgotten on Galaxy Z Fold7" (the other side forgot)
function linkStatus(pairing: Pairing | null, link: LinkState) {
  if (!pairing) {
    if (link.forgottenBy) return { ok: false, text: t('Not paired · forgotten on {name}', { name: link.forgottenBy }) }
    return { ok: false, text: t('Not paired') }
  }
  if (link.connected) return { ok: true, text: t('Connected') }
  return { ok: false, text: notConnected(link) }
}

// Also in the 📱 list (PhoneButton.tsx)
export function notConnected(link: LinkState) {
  if (!link.lastSeen) return t('Not connected')
  const day = nearDay(link.lastSeen)
  if (day === t('Yesterday')) return t('Not connected · last seen {when}', { when: lowerFirst(lineTime(link.lastSeen)) })
  if (day === t('Today')) return t('Not connected · last seen {time}', { time: clockTime(link.lastSeen) })
  return t('Not connected · last seen {date}', { date: shortDate(link.lastSeen) })
}

type Pinged = { kind: 'busy' } | { kind: 'answered'; ms: number } | { kind: 'failed'; text: string }

// The same rows on both sides: the other device (its name and status) with Pair… or Forget, then
// once paired "Test the connection" with Ping (grayed while not connected; the other side gets a notice)
function LinkRows({ pairing, name, about, onPair }: {
  pairing: Pairing | null
  name: string
  about: React.ReactNode
  onPair: () => void
}) {
  const link = useLink()
  const [pinged, setPinged] = useState<Pinged | null>(null)
  const connected = useRef(link.connected)
  connected.current = link.connected

  // A new connection (or a lost one): the last answer no longer says anything
  useEffect(() => setPinged(null), [link.connected])

  async function tryLink() {
    setPinged({ kind: 'busy' })
    try {
      const ms = await ping()
      setPinged({ kind: 'answered', ms })
    } catch (e) {
      if (!connected.current) return setPinged(null)
      setPinged({ kind: 'failed', text: e === 'no-answer' ? t('No answer') : t('Not connected') })
    }
  }

  const pingStatus =
    pinged?.kind === 'busy'
      ? { ok: false, text: t('Pinging…'), busy: true }
      : pinged?.kind === 'answered'
        ? { ok: true, text: t('Answered in {ms} ms', { ms: decimal(pinged.ms, 0) }) }
        : pinged?.kind === 'failed'
          ? { ok: false, text: pinged.text }
          : null
  return (
    <>
      <SettingRow
        label={pairing ? pairing.name : name}
        about={about}
        status={linkStatus(pairing, link)}
      >
        {pairing ? (
          <button className="setting-button" onClick={() => void forgetPairing()}>
            {t('Forget')}
          </button>
        ) : (
          <button className="setting-button" onClick={onPair}>
            {t('Pair…')}
          </button>
        )}
      </SettingRow>
      {pairing && (
        <SettingRow
          label={t('Test the connection')}
          desc={t('The other device shows a short notice.')}
          status={pingStatus}
        >
          <button className="setting-button" disabled={!link.connected || pinged?.kind === 'busy'} onClick={() => void tryLink()}>
            {t('Ping')}
          </button>
        </SettingRow>
      )}
    </>
  )
}

type FoundPc = { address: string; name: string }
type Step =
  | { kind: 'asking' } // Android's "Nearby devices"
  | { kind: 'denied' }
  | { kind: 'looking' }
  | { kind: 'list'; pcs: FoundPc[] }
  | { kind: 'none' }
  | { kind: 'code'; pc: FoundPc }

// The phone's pairing window: "Nearby devices" (Android 17, asked once), then the PCs showing a
// code on this Wi-Fi (one: straight to its code, several: a list), then the code, which pairs at
// its 6th digit. A window that asks: Cancel, no ✕.
export function PcPairWindow({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'asking' })
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ title?: string; text: string } | null>(null) // no title: about the code, under its field
  const open = useRef(true)
  const fieldRef = useRef<HTMLInputElement>(null)

  async function look() {
    setError(null)
    setStep({ kind: 'asking' })
    try {
      const { allowed } = await invoke<{ allowed: boolean }>('local_network', { open: false })
      if (!open.current) return
      if (!allowed) return setStep({ kind: 'denied' })
      setStep({ kind: 'looking' })
      const pcs = await invoke<FoundPc[]>('pc_find')
      if (!open.current) return
      if (pcs.length === 0) setStep({ kind: 'none' })
      else if (pcs.length === 1) choose(pcs[0])
      else setStep({ kind: 'list', pcs })
    } catch (e) {
      if (!open.current) return
      setStep({ kind: 'none' })
      setError({ text: String(e) })
    }
  }

  function choose(pc: FoundPc) {
    setError(null)
    setCode('')
    setStep({ kind: 'code', pc })
  }

  useEffect(() => {
    open.current = true
    void look()
    return () => {
      open.current = false
    }
  }, [])

  // Back from Android's settings with "Nearby devices" allowed: goes on by itself
  useEffect(() => {
    if (step.kind !== 'denied') return
    const back = () => document.visibilityState === 'visible' && void look()
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [step.kind])

  useEffect(() => {
    if (step.kind === 'code' && !busy) fieldRef.current?.focus()
  }, [step, busy])

  async function type(value: string) {
    const digits = value.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (digits.length < 6 || step.kind !== 'code' || busy) return
    const pc = step.pc
    setBusy(true)
    setError(null)
    try {
      const paired = await invoke<{ key: string; name: string }>('pc_pair', { address: pc.address, code: digits })
      // Saved even if the window closed meanwhile: the PC has paired already
      const saved = await savePairing({ key: paired.key, name: paired.name, address: pc.address })
      if (!open.current) return
      if (saved) return onClose()
      setBusy(false)
      setCode('')
      setError({ title: t('Android couldn’t store the pairing'), text: t('On the PC: Settings → Phone → Pair… for a new code.') })
    } catch (e) {
      if (!open.current) return
      setBusy(false)
      setCode('')
      const message = String(e)
      const wrong = /^wrong:(\d+)$/.exec(message)
      if (wrong && Number(wrong[1]) > 0) setError({ text: plural(Number(wrong[1]), 'Wrong code · {n} try left', 'Wrong code · {n} tries left') })
      else if (wrong) setError({ text: t('Wrong code 3 times. The PC shows a new one: type it.') })
      else if (message === 'stopped') setError({ title: t('Wrong code too many times'), text: t('On the PC: Settings → Phone → Pair… for a new code.') })
      else if (message === 'not-pairing') setError({ title: t('{name} isn’t showing a code', { name: pc.name }), text: t('On the PC: Settings → Phone → Pair…') })
      else setError({ title: t('Couldn’t reach {name}', { name: pc.name }), text: message })
    }
  }

  const title = step.kind === 'code' ? t('Pair with {name}', { name: step.pc.name }) : t('Pair with a PC')
  return (
    <Window className="dialog pair-window" label={title} onClose={onClose}>
      <h2>{title}</h2>
      {(step.kind === 'asking' || step.kind === 'looking') && (
        <p className="loading-line">
          <Spinner />
          {step.kind === 'asking' ? t('Asking Android for “Nearby devices”…') : t('Looking for SyncR on your Wi-Fi…')}
        </p>
      )}
      {step.kind === 'denied' && (
        <p>{t('SyncR needs “Nearby devices” to find your PC on the Wi-Fi. Allow it in Android’s settings (Permissions), then come back.')}</p>
      )}
      {step.kind === 'list' && (
        <div className="pair-list">
          {step.pcs.map((pc) => (
            <button key={pc.address} type="button" onClick={() => choose(pc)}>
              {pc.name}
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
      {step.kind === 'none' && (
        <ErrorBox
          title={t('No PC found')}
          detail={<>{t('On the PC, open SyncR → Settings → Phone → Pair… Both must be on the same Wi-Fi.')}{error && <div>{error.text}</div>}</>}
        />
      )}
      {step.kind === 'code' && (
        <>
          <p>{t('Type the code shown on the PC')}</p>
          <input
            ref={fieldRef}
            className="pair-field"
            value={code}
            placeholder="000000" // i18n-ok
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label={t('Code')}
            disabled={busy}
            aria-invalid={(error && !error.title) || undefined}
            onChange={(e) => void type(e.target.value)}
          />
          {error && !error.title && <FieldError>{error.text}</FieldError>}
          {busy && (
            <p className="loading-line">
              <Spinner />
              {t('Pairing…')}
            </p>
          )}
        </>
      )}
      {error?.title && <ErrorBox title={error.title} detail={error.text} />}
      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>
          {t('Cancel')}
        </button>
        {step.kind === 'denied' && (
          <button type="button" className="primary" onClick={() => void invoke('local_network', { open: true })}>
            {t('Open settings')}
          </button>
        )}
        {step.kind === 'none' && (
          <button type="button" className="primary" onClick={() => void look()}>
            {t('Try again')}
          </button>
        )}
      </div>
    </Window>
  )
}
