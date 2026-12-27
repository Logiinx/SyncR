import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { createPassphrase, hasPassphrase, MIN_PASSPHRASE_LENGTH, unlock } from './crypto'
import Window from './Window'
import Spinner from './Spinner'
import SubmitButton from './SubmitButton'
import SecretField from './SecretField'
import ErrorBox, { FieldError } from './ErrorBox'

// Asks for the sync passphrase. First device: create it (typed twice). Other devices: enter it.
// Closing it without a passphrase is fine: sync just stays locked.
// note: why it's asked again (e.g. the PC's key was moved under Windows encryption, SyncButton)
function PassphraseDialog({ note, onClose }: { note?: string; onClose: () => void }) {
  const [mode, setMode] = useState<'loading' | 'create' | 'unlock'>('loading')
  const [passphrase, setPassphrase] = useState('')
  const [repeat, setRepeat] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ field?: 'first' | 'repeat'; text: string } | null>(null) // no field: in a box
  const inputRef = useRef<HTMLInputElement>(null)

  function check() {
    hasPassphrase()
      .then((exists) => setMode(exists ? 'unlock' : 'create'))
      .catch((e) => setError({ text: e instanceof Error ? e.message : String(e) }))
  }
  useEffect(check, [])

  useEffect(() => {
    if (mode !== 'loading') inputRef.current?.focus()
  }, [mode])

  async function submit() {
    if (busy || mode === 'loading') return
    setError(null)
    if (mode === 'create') {
      if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
        setError({ field: 'first', text: t('Use at least {n} characters', { n: MIN_PASSPHRASE_LENGTH }) })
        return
      }
      if (passphrase !== repeat) {
        setError({ field: 'repeat', text: t('The two passphrases are different') })
        return
      }
    }
    setBusy(true)
    try {
      if (mode === 'create') await createPassphrase(passphrase)
      else if (!(await unlock(passphrase))) {
        setError({ field: 'first', text: t('Wrong passphrase') })
        setBusy(false)
        inputRef.current?.select()
        return
      }
      onClose()
    } catch (e) {
      setError({ text: e instanceof Error ? e.message : String(e) })
      setBusy(false)
    }
  }

  const failed = { loading: t('Couldn’t check Dropbox'), create: t('Couldn’t create the passphrase'), unlock: t('Couldn’t check the passphrase') }[mode]
  const type = visible ? 'text' : 'password'

  return (
    <Window
      className="dialog"
      label={t('Passphrase')}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <h2>{mode === 'create' ? t('Create a passphrase') : t('Enter your passphrase')}</h2>
      {mode === 'loading' && !error && (
        <p className="loading-line">
          <Spinner /> {t('Checking Dropbox…')}
        </p>
      )}
      {mode === 'create' && (
        <p>
          {t('Your notes are encrypted with it before they go to Dropbox. You’ll enter it once on each device. If you forget it, the copies in Dropbox can’t be read. Your notes on each device are still fine.')}
        </p>
      )}
      {mode === 'unlock' && <p>{note ?? t('The passphrase you created on your other device.')}</p>}

      {mode !== 'loading' && (
        <>
          <SecretField
            inputRef={inputRef}
            value={passphrase}
            placeholder={t('Passphrase')}
            autoComplete={mode === 'create' ? 'new-password' : 'current-password'}
            onChange={setPassphrase}
            visible={visible}
            onToggle={() => setVisible(!visible)}
            invalid={error?.field === 'first'}
          />
          {error?.field === 'first' && <FieldError>{error.text}</FieldError>}
          {mode === 'create' && (
            <input
              type={type}
              value={repeat}
              placeholder={t('Repeat passphrase')}
              autoComplete="new-password"
              aria-invalid={error?.field === 'repeat' || undefined}
              onChange={(e) => setRepeat(e.target.value)}
            />
          )}
          {error?.field === 'repeat' && <FieldError>{error.text}</FieldError>}
        </>
      )}

      {error && !error.field && (
        <ErrorBox
          title={failed}
          detail={error.text}
          action={mode === 'loading' ? { label: t('Try again'), onClick: () => { setError(null); check() } } : undefined}
        />
      )}

      <div className="dialog-buttons">
        <button type="button" onClick={onClose}>
          {t('Not now')}
        </button>
        <SubmitButton
          busy={busy}
          disabled={mode === 'loading'}
          label={mode === 'create' ? t('Create') : t('Unlock')}
          busyLabel={mode === 'create' ? t('Creating…') : t('Unlocking…')}
        />
      </div>
    </Window>
  )
}

export default PassphraseDialog
