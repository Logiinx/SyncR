import { useCallback, useEffect, useState } from 'react'
import { ModuleSwitch, SettingRow } from './SettingsCard'
import SecretField from './SecretField'
import { problemText, saveAirPurifier, statusLine, useAirPurifier } from './airPurifier'
import { t } from './i18n'
import { VesyncError, readStatus, refreshPurifier, signIn, signOut, useVesyncAccount } from './vesync'

// Settings → Air purifier (airPurifier.ts): on or off, the VeSync sign-in and the purifier's state.
// Signed out: email + password + Sign in. Signed in: the account (Sign out) and the purifier's
// state, read when the section opens. The password is only kept in this form while typing.

const describe = (error: unknown) => (error instanceof VesyncError ? problemText(error.problem) : String(error))

export default function AirPurifierSection() {
  const settings = useAirPurifier()
  const account = useVesyncAccount()
  return (
    <>
      <ModuleSwitch
        name={t('Air purifier')}
        desc={t('Control a Levoit Core 300S, as in the VeSync app.')}
        about={t('SyncR talks to VeSync’s servers with your VeSync account, so it needs the internet. Only the Core 300S for now.')}
        on={settings.on}
        onChange={(on) => saveAirPurifier({ on })}
      />
      <fieldset className="settings-part" disabled={!settings.on}>
        <h4 className="settings-card-sub">{t('VeSync account')}</h4>
        {account?.signedIn ? <SignedIn email={account.email} on={settings.on} /> : <SignInRows email={account?.email ?? ''} />}
      </fieldset>
    </>
  )
}

function SignInRows({ email: savedEmail }: { email: string }) {
  const [email, setEmail] = useState(savedEmail)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(savedEmail ? problemText('signed-out') : null)

  async function submit() {
    setBusy(true)
    setMessage(t('Signing in…'))
    try {
      await signIn(email.trim(), password)
      setPassword('')
      setMessage(null)
    } catch (error) {
      // Signed in, but no Core 300S: the account rows show it; anything else stays here
      if (!(error instanceof VesyncError && error.problem === 'no-purifier')) setMessage(describe(error))
    }
    setBusy(false)
  }

  const ready = email.includes('@') && password !== '' && !busy
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) void submit()
      }}
    >
      <SettingRow label={t('Email')} className="settings-row-field">
        <input type="email" aria-label={t('Email')} value={email} autoComplete="username" spellCheck={false} disabled={busy} onChange={(e) => setEmail(e.target.value)} />
      </SettingRow>
      <SettingRow label={t('Password')} className="settings-row-field">
        <SecretField
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
          what={t('password')}
          visible={showPassword}
          onToggle={() => setShowPassword(!showPassword)}
          disabled={busy}
        />
      </SettingRow>
      <SettingRow
        label={t('Sign in to VeSync')}
        desc={t('Your password is only used to sign in; SyncR doesn’t keep it.')}
        status={message ? { ok: false, text: message, busy } : null}
      >
        <button type="submit" className="setting-button" disabled={!ready}>
          {t('Sign in')}
        </button>
      </SettingRow>
    </form>
  )
}

function SignedIn({ email, on }: { email: string; on: boolean }) {
  const account = useVesyncAccount()
  const purifier = account?.purifier ?? null
  const [state, setState] = useState<{ ok: boolean; text: string; busy?: boolean }>({ ok: false, text: '' })

  const check = useCallback(async () => {
    setState({ ok: false, text: t('Checking…'), busy: true })
    try {
      if (!purifier) await refreshPurifier()
      const status = await readStatus()
      setState({ ok: true, text: statusLine(status) })
    } catch (error) {
      setState({ ok: false, text: describe(error) })
    }
  }, [purifier])

  // Read when the section opens (and when the module is turned on)
  useEffect(() => {
    if (on) void check()
  }, [on]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <SettingRow label={t('Account')} desc={email}>
        <button className="setting-button" onClick={signOut}>
          {t('Sign out')}
        </button>
      </SettingRow>
      <SettingRow label={purifier?.name || t('Purifier')} status={state.text ? state : null}>
        <button className="setting-button" disabled={state.busy} onClick={() => void check()}>
          {t('Check again')}
        </button>
      </SettingRow>
    </>
  )
}
