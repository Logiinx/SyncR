import { useCallback, useEffect, useState } from 'react'
import { invoke } from './invoke'
import { Column, ModuleSwitch, SettingRow, SettingsPart } from './SettingsCard'
import SecretField from './SecretField'
import { FILTER_ALERT_LEVELS, REFRESH_CHOICES, problemText, refreshText, saveAirPurifier, statusLine, useAirPurifier } from './airPurifier'
import { checkNow, useLive } from './purifierLive'
import { percentText, t } from './i18n'
import { isAndroidApp, isPcApp } from './platform'
import { VesyncError, refreshPurifier, signIn, signOut, useVesyncAccount } from './vesync'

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
      <SettingsPart disabled={!settings.on}>
        <Column />
        <h4 className="settings-card-sub">{t('VeSync account')}</h4>
        {account?.signedIn ? <SignedIn email={account.email} on={settings.on} /> : <SignInRows email={account?.email ?? ''} />}
        {isAndroidApp() && <MiniRemoteRows />}
        {isPcApp() && <Column />}
        {isPcApp() && <h4 className="settings-card-sub">{t('Where it shows')}</h4>}
        {isPcApp() && <WhereRows />}
      </SettingsPart>
    </>
  )
}

// PC: the taskbar strip, the title bar's button, or both (mockup purifier-in-app-and-queue.html, 2A)
function WhereRows() {
  const settings = useAirPurifier()
  return (
    <>
      <SettingRow label={t('In the taskbar')} desc={t('The air’s number by the clock.')} about={t('A click on it opens the remote.')}>
        <input type="checkbox" checked={settings.inTaskbar} onChange={(e) => saveAirPurifier({ inTaskbar: e.target.checked })} />
      </SettingRow>
      <SettingRow label={t('In SyncR')} desc={t('A button at the top of the window.')} about={t('The air’s number too. A click on it opens the remote.')}>
        <input type="checkbox" checked={settings.inSyncR} onChange={(e) => saveAirPurifier({ inSyncR: e.target.checked })} />
      </SettingRow>
    </>
  )
}

// Phone: how the mini remote opens, besides its tile (mockup purifier-own-app.html, A). Both are
// Android's own state (PurifierApp.kt), so read again when SyncR comes back in front: the small app
// can be removed from the home screen, and Android's question may close without an answer.
type Entries = { app: boolean; shortcut: boolean }

function MiniRemoteRows() {
  const [entries, setEntries] = useState<Entries | null>(null)
  const [failed, setFailed] = useState(false) // installing or removing the small app

  const ask = useCallback((change: Partial<Entries> = {}) => invoke<Entries>('phone_purifier_entries', change).then(setEntries), [])

  useEffect(() => {
    const look = () => void ask().catch((error) => console.error('Purifier entries:', error))
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [ask])

  function change(change: Partial<Entries>) {
    setFailed(false)
    ask(change).catch((error) => {
      console.error('Purifier entries:', error)
      if (change.app !== undefined) setFailed(true)
    })
  }

  return (
    <>
      <h4 className="settings-card-sub">{t('Mini remote')}</h4>
      <SettingRow
        label={t('Its own app')}
        desc={t('A small “Purifier” app, for One Hand Operation’s app panel.')}
        status={failed ? { ok: false, text: t('It didn’t work: try again') } : null}
      >
        <input type="checkbox" disabled={!entries} checked={!!entries?.app} onChange={(e) => change({ app: e.target.checked })} />
      </SettingRow>
      <SettingRow label={t('Its shortcut')} desc={t('“Purifier” in Android’s list of shortcuts, for a swipe or the home screen.')}>
        <input type="checkbox" disabled={!entries} checked={!!entries?.shortcut} onChange={(e) => change({ shortcut: e.target.checked })} />
      </SettingRow>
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
  const settings = useAirPurifier()
  const account = useVesyncAccount()
  const purifier = account?.purifier ?? null
  const live = useLive()
  const [problem, setProblem] = useState<string | null>(null) // looking for the purifier failed

  const check = useCallback(async () => {
    setProblem(null)
    try {
      if (!purifier) await refreshPurifier()
      await checkNow()
    } catch (error) {
      setProblem(describe(error))
    }
  }, [purifier])

  // Read when the section opens (and when the module is turned on)
  useEffect(() => {
    if (on) void check()
  }, [on]) // eslint-disable-line react-hooks/exhaustive-deps

  const state = live.checking
    ? { ok: false, text: t('Checking…'), busy: true }
    : problem
      ? { ok: false, text: problem }
      : live.problem
        ? { ok: false, text: problemText(live.problem) }
        : live.status
          ? { ok: true, text: statusLine(live.status) }
          : null
  return (
    <>
      <SettingRow label={t('Account')} desc={email}>
        <button className="setting-button" onClick={signOut}>
          {t('Sign out')}
        </button>
      </SettingRow>
      <SettingRow label={purifier?.name || t('Purifier')} status={state}>
        <button className="setting-button" disabled={live.checking} onClick={() => void check()}>
          {t('Check again')}
        </button>
      </SettingRow>
      <SettingRow
        label={t('Refresh every')}
        desc={
          // The phone reads only while its page is open (purifierLive.ts)
          isAndroidApp()
            ? t('Only while the Air purifier page is open; also when you open it or come back to SyncR.')
            : t('SyncR also asks VeSync each time the remote opens.')
        }
        about={t('Very often (5 s) means many requests to VeSync, which might slow your account down.')}
      >
        <select value={settings.refresh} onChange={(e) => saveAirPurifier({ refresh: Number(e.target.value) })}>
          {REFRESH_CHOICES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {refreshText(seconds)}
            </option>
          ))}
        </select>
      </SettingRow>
      {isPcApp() && (
        <SettingRow
          label={t('Filter alert')}
          desc={t('The pop-up warns you when the filter gets this low.')}
          about={t('At or below this level, once. It warns again only after the filter is reset.')}
        >
          <select value={settings.filterAlert} onChange={(e) => saveAirPurifier({ filterAlert: Number(e.target.value) })}>
            {FILTER_ALERT_LEVELS.map((level) => (
              <option key={level} value={level}>
                {level ? percentText(level) : t('Off|alert')}
              </option>
            ))}
          </select>
        </SettingRow>
      )}
    </>
  )
}
