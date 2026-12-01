import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import InfoTip from './InfoTip'
import Spinner from './Spinner'
import Window from './Window'
import { SettingRow } from './SettingsCard'
import { plural, t } from './i18n'
import { forgetPairing, savePairing, usePairing } from './phoneLink'

// Settings → Phone (PC) and Settings → PC (phone): pair the two apps with a 6-digit code, or
// forget the pairing (phoneLink.ts; mockup .claude/mockups/phone-pairing.html, 1A and 2A). The PC
// shows the code inside its section; the phone finds the PC on the Wi-Fi and takes the code in a
// window opened in place of Settings (PcPairWindow).

type ShownCode = { code: string; until: number; renewed: boolean }

const spaced = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`

const minutes = (ms: number) => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// The PC: Pair… shows a code (the port opens) until the phone pairs, the code runs out, Cancel or
// Settings closes. 3 wrong tries: a new code; 3 codes used up: pairing stops.
export function PhoneSection() {
  const pairing = usePairing()
  const [shown, setShown] = useState<ShownCode | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now)
  const showing = useRef(false)
  showing.current = shown !== null

  useEffect(() => {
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
      setError(t('The code ran out. Click Pair… for a new code.'))
    }, 1000)
    return () => clearInterval(timer)
  }, [shown])

  async function pair() {
    setError(null)
    try {
      const code = await invoke<{ code: string; seconds: number }>('phone_pair_start')
      setNow(Date.now())
      setShown({ code: code.code, until: Date.now() + code.seconds * 1000, renewed: false })
    } catch (e) {
      setError(e === 'port' ? t('Another SyncR on this PC is using the link. Close it, then try again.') : String(e))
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
            <span className="pair-code-hint wrong">{t('Wrong code 3 times: here’s a new one')}</span>
          ) : (
            <span className="pair-code-hint">
              {t('Waiting for the phone… · valid {time}', { time: minutes(shown.until - now) })}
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
      <SettingRow
        label={
          <>
            {pairing ? pairing.name : t('Phone')}
            <InfoTip label={t('About the phone link')}>{t('Links this PC with SyncR on your Android phone, on the home Wi-Fi only.')}</InfoTip>
          </>
        }
        status={pairing ? { ok: true, text: t('Paired') } : { ok: false, text: t('Not paired') }}
      >
        {pairing ? (
          <button className="setting-button" onClick={() => void forgetPairing()}>
            {t('Forget')}
          </button>
        ) : (
          <button className="setting-button" onClick={() => void pair()}>
            {t('Pair…')}
          </button>
        )}
      </SettingRow>
      {error && <p className="dialog-error settings-error">{error}</p>}
    </>
  )
}

// The phone: Pair… opens PcPairWindow (onPair), in place of Settings
export function PcSection({ onPair }: { onPair: () => void }) {
  const pairing = usePairing()
  return (
    <SettingRow
      label={
        <>
          {pairing ? pairing.name : t('PC')}
          <InfoTip label={t('About the PC link')}>{t('Links this phone with SyncR on your PC, on the home Wi-Fi only.')}</InfoTip>
        </>
      }
      status={pairing ? { ok: true, text: t('Paired') } : { ok: false, text: t('Not paired') }}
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
  const [error, setError] = useState<string | null>(null)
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
      setError(String(e))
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
      await savePairing({ key: paired.key, name: paired.name, address: pc.address })
      if (open.current) onClose()
    } catch (e) {
      if (!open.current) return
      setBusy(false)
      setCode('')
      const message = String(e)
      const wrong = /^wrong:(\d+)$/.exec(message)
      if (wrong && Number(wrong[1]) > 0) setError(plural(Number(wrong[1]), 'Wrong code · {n} try left', 'Wrong code · {n} tries left'))
      else if (wrong) setError(t('Wrong code 3 times. The PC shows a new one: type it.'))
      else if (message === 'stopped') setError(t('Wrong code too many times. On the PC: Settings → Phone → Pair… for a new code.'))
      else if (message === 'not-pairing') setError(t('{name} isn’t showing a code. On the PC: Settings → Phone → Pair…', { name: pc.name }))
      else setError(t('Could not reach {name}: {error}', { name: pc.name, error: message }))
    }
  }

  const title = step.kind === 'code' ? t('Pair with {name}', { name: step.pc.name }) : t('Pair with a PC')
  return (
    <Window className="dialog pair-window" label={title} onClose={onClose}>
      <h2>{title}</h2>
      {(step.kind === 'asking' || step.kind === 'looking') && (
        <p className="pair-looking">
          <Spinner size={12} />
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
        <>
          <p className="dialog-error">{t('No PC found')}</p>
          <p>{t('On the PC, open SyncR → Settings → Phone → Pair… Both must be on the same Wi-Fi.')}</p>
        </>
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
            onChange={(e) => void type(e.target.value)}
          />
          {busy && (
            <p className="pair-looking">
              <Spinner size={12} />
              {t('Pairing…')}
            </p>
          )}
        </>
      )}
      {error && step.kind !== 'none' && <p className="dialog-error">{error}</p>}
      {error && step.kind === 'none' && <p className="pair-detail">{error}</p>}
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
