import { useEffect, useRef, useState } from 'react'
import { t, textKey } from './i18n'
import Window from './Window'
import SubmitButton from './SubmitButton'
import SecretField from './SecretField'
import ErrorBox, { FieldError } from './ErrorBox'
import { changePin, checkPin, MIN_PIN_LENGTH, turnPinOff, turnPinOn } from './pinLock'

// Settings → App → PIN lock (pinLock.ts): turn it on (new PIN twice), change it (current PIN,
// then the new one twice), turn it off (current PIN). Opened in place of Settings, back after.
// Turning on doesn't lock now: the PIN is asked at the next start.

export type PinDialogMode = 'on' | 'change' | 'off'

const TEXT = {
  on: { title: textKey('Turn on the PIN lock'), button: textKey('Turn on'), busy: textKey('Turning on…'), failed: textKey('Couldn’t turn on the PIN lock') },
  change: { title: textKey('Change your PIN'), button: textKey('Change'), busy: textKey('Changing…'), failed: textKey('Couldn’t change your PIN') },
  off: { title: textKey('Turn off the PIN lock'), button: textKey('Turn off'), busy: textKey('Turning off…'), failed: textKey('Couldn’t turn off the PIN lock') },
}

function PinDialog({ mode, onClose }: { mode: PinDialogMode; onClose: () => void }) {
  const [current, setCurrent] = useState('')
  const [pin, setPin] = useState('')
  const [repeat, setRepeat] = useState('')
  const [showCurrent, setShowCurrent] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ field?: 'current' | 'new' | 'repeat'; text: string } | null>(null) // no field: in a box
  const firstRef = useRef<HTMLInputElement>(null)
  const asksCurrent = mode !== 'on'
  const asksNew = mode !== 'off'

  useEffect(() => firstRef.current?.focus(), [])

  async function submit() {
    if (busy) return
    setError(null)
    if (asksCurrent && !current) return firstRef.current?.focus()
    if (asksNew && pin.length < MIN_PIN_LENGTH) return setError({ field: 'new', text: t('Use at least {n} characters', { n: MIN_PIN_LENGTH }) })
    if (asksNew && pin !== repeat) return setError({ field: 'repeat', text: t('The two PINs are different') })
    setBusy(true)
    try {
      if (asksCurrent && !(await checkPin(current))) {
        setBusy(false)
        setCurrent('')
        setError({ field: 'current', text: t('Wrong PIN') })
        return firstRef.current?.focus()
      }
      if (mode === 'on') await turnPinOn(pin)
      else if (mode === 'change') await changePin(pin)
      else await turnPinOff()
      onClose()
    } catch (e) {
      setBusy(false)
      setError({ text: e instanceof Error ? e.message : String(e) })
    }
  }

  const under = (field: 'current' | 'new' | 'repeat') => error?.field === field && <FieldError>{error.text}</FieldError>

  return (
    <Window
      className="dialog"
      label={TEXT[mode].title}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <h2>{t(TEXT[mode].title)}</h2>
      {mode === 'on' && <p>{t('SyncR will ask for it at every start. Forgot it? Your sync passphrase opens your notes too.')}</p>}
      {mode === 'off' && <p>{t('SyncR will open without a PIN. Your notes stay encrypted on this PC.')}</p>}
      {asksCurrent && (
        <>
          <SecretField
            inputRef={firstRef}
            value={current}
            onChange={setCurrent}
            placeholder={t('Current PIN')}
            autoComplete="current-password"
            visible={showCurrent}
            onToggle={() => setShowCurrent(!showCurrent)}
            invalid={error?.field === 'current'}
          />
          {under('current')}
        </>
      )}
      {asksNew && (
        <>
          <SecretField
            inputRef={asksCurrent ? undefined : firstRef}
            value={pin}
            onChange={setPin}
            placeholder={t('New PIN')}
            autoComplete="new-password"
            visible={showNew}
            onToggle={() => setShowNew(!showNew)}
            invalid={error?.field === 'new'}
          />
          {under('new')}
          <input
            type={showNew ? 'text' : 'password'}
            value={repeat}
            placeholder={t('Repeat PIN')}
            autoComplete="new-password"
            spellCheck={false}
            aria-invalid={error?.field === 'repeat' || undefined}
            onChange={(e) => setRepeat(e.target.value)}
          />
          {under('repeat')}
        </>
      )}

      {error && !error.field && <ErrorBox title={t(TEXT[mode].failed)} detail={error.text} />}

      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>
          {t('Cancel')}
        </button>
        <SubmitButton busy={busy} label={t(TEXT[mode].button)} busyLabel={t(TEXT[mode].busy)} />
      </div>
    </Window>
  )
}

export default PinDialog
