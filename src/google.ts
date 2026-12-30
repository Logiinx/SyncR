import { invoke } from './invoke'
import { t } from './i18n'
import { readAgain } from './hiccups'
import { db } from './db'
import { igdbProxyFetch } from './igdb'
import { getSecret, GOOGLE_SECRET, setSecret } from './secrets'
import { addressParams, ANDROID_RETURN, base64Url, challengeFor, isOwnSignInState, newSignInState, openSignInPage, returnKind } from './signIn'
import { isAndroidApp, isPcApp } from './platform'

// Google Calendar sign-in (OAuth 2 with PKCE). Google only gives a lasting sign-in (refresh
// token) to a web app when the request includes the client secret, which can't be in the app
// (public code): the token requests go through SyncR's proxy (proxy/igdb-worker.js,
// /google/token), which adds it. The client id is public by design.
// The sign-in is remembered per device, not synced (secrets.ts: encrypted on the PC).
// Gmail accounts (gmail.ts) use the same client and helpers, with sign-ins of their own.

export const CLIENT_ID = '563825863957-5652bv9llkma5mp1ipll2hc9kt1ouc3o.apps.googleusercontent.com' // i18n-ok
const SCOPE = 'https://www.googleapis.com/auth/calendar.events'
const VERIFIER_KEY = 'syncr.google.verifier'

const REQUEST_TIMEOUT_MS = 30_000

interface Auth {
  refreshToken: string
  accessToken?: string
  expiresAt?: number // ms since epoch
  name?: string // the Google profile's name (or the main calendar's name: the account's email)
}

// The app's own address: http://localhost:5173/, http://localhost:4173/SyncR/,
// https://logiinx.github.io/SyncR/
export const appAddress = () => new URL(import.meta.env.BASE_URL, location.origin).href

// Where Google sends the user back; must be a redirect URI of the client in Google Cloud. The
// app's own address, except in the PC app: there the sign-in runs in the normal browser, and
// SyncR listens for the return on this address (src-tauri/src/lib.rs, google_sign_in). The
// Android app's come back to the web version's address (signIn.ts).
const PC_ADDRESS = 'http://localhost:47615/'
export const redirectUri = () => (isPcApp() ? PC_ADDRESS : isAndroidApp() ? ANDROID_RETURN : appAddress())

function loadAuth(): Auth | null {
  try {
    return JSON.parse(getSecret(GOOGLE_SECRET) ?? 'null')
  } catch {
    return null
  }
}

function saveAuth(auth: Auth | null) {
  void setSecret(GOOGLE_SECRET, auth ? JSON.stringify(auth) : null)
  if (!auth) {
    db.events.clear() // signed out: the stored events go too (calendarEvents.ts)
  }
  window.dispatchEvent(new Event('google-change'))
}

export const isConnected = () => loadAuth() !== null
export const connectedName = () => loadAuth()?.name

// True right after coming back from Google Calendar's sign-in page
export const isGoogleReturn = (params = addressParams()) => returnKind(params) === 'google'

// ---------- Sign in / out ----------

type Result = { ok: boolean; text: string }

// Opens Google's sign-in page. Google comes back with ?state=google-…&code=…
// Phone/browser: leaves the app (finishConnect() completes it on return; returns null). The
// Android app opens it in a browser sheet over the app, and gets the answer through a link.
// PC app: the page opens in the normal browser and this waits for its return (lib.rs), then
// completes the sign-in and returns the result.
export async function connect(): Promise<Result | null> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)))
  localStorage.setItem(VERIFIER_KEY, verifier)
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    scope: `${SCOPE} openid profile`, // profile: the name shown in Settings ("Connected as …") (i18n-ok)
    state: newSignInState('google'),
    code_challenge: await challengeFor(verifier),
    code_challenge_method: 'S256',
    redirect_uri: redirectUri(),
    access_type: 'offline', // gives a refresh token, so no re-login
    prompt: 'consent', // without it, Google sends the refresh token only the very first time
  })
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${params}`
  if (!isPcApp()) {
    await openSignInPage(url)
    return null
  }
  return finish(await signInInBrowser(url))
}

// PC app: opens Google's page in the normal browser and waits for its answer (lib.rs). One at a
// time: a new sign-in ends the one still waiting (its browser tab was closed, say).
export async function signInInBrowser(url: string) {
  try {
    return new URLSearchParams(await invoke<string>('google_sign_in', { url }))
  } catch (error) {
    if (error === 'replaced') throw new Error(t('Replaced by a newer Google sign-in'))
    if (error === 'timeout') throw new Error(t('Google sign-in timed out. Try again.'))
    if (error === 'busy') throw new Error(t('Google can’t answer SyncR: another program is in the way. Try again later.'))
    throw error
  }
}

// Asks Google for tokens through the proxy (it adds the client secret)
export async function tokenRequest(body: Record<string, string>) {
  return igdbProxyFetch('google/token', JSON.stringify(body), REQUEST_TIMEOUT_MS)
}

// Call once at startup. If we just came back from Google, finish the sign-in. The Android app
// also calls it with each answer that comes through a link (`params`).
// Returns null if there was nothing to do, otherwise a message for the user (ok: it worked).
export async function finishConnect(params?: URLSearchParams): Promise<Result | null> {
  if (!isGoogleReturn(params)) return null
  const answer = params ?? addressParams() // read before the address is cleaned
  if (!params) history.replaceState(null, '', appAddress()) // removes ?code=… from the address bar
  return finish(answer)
}

// Google's answer (what came after "?"): gets the tokens
async function finish(params: URLSearchParams): Promise<Result> {
  const fail = (text: string) => ({ ok: false, text })
  const code = params.get('code')
  const error = params.get('error')
  const granted = params.get('scope') ?? ''
  const verifier = localStorage.getItem(VERIFIER_KEY)
  localStorage.removeItem(VERIFIER_KEY)
  const ownState = isOwnSignInState('google', params.get('state'))

  if (error) return fail(error === 'access_denied' ? t('Google Calendar: sign-in cancelled.') : t('Google Calendar: {error}', { error }))
  // Not the latest sign-in started here (an older tab, or a link from someone else)
  if (!verifier || !code || !ownState) return fail(t('Google Calendar sign-in expired. Try again.'))
  // Google's consent page lets the user untick the calendar permission
  if (!granted.split(' ').includes(SCOPE)) {
    return fail(t('Google Calendar: SyncR needs the calendar permission. Connect again and keep it ticked.'))
  }

  const res = await tokenRequest({ code, code_verifier: verifier, redirect_uri: redirectUri() })
  if (!res.ok) return fail(t('Google Calendar sign-in failed ({status}): {details}', { status: res.status, details: await res.text() }))
  const data = await res.json()
  saveAuth({
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000,
    name: profileName(data.id_token),
  })

  // No profile name (the user unticked it): the calendar's name (the account's email) instead.
  // Not essential, so errors are ignored.
  if (!loadAuth()?.name) {
    try {
      const list = await calendarApi('calendars/primary/events?maxResults=1')
      const auth = loadAuth()
      if (auth) saveAuth({ ...auth, name: list.summary })
    } catch {
      // ignore
    }
  }
  return { ok: true, text: t('Google Calendar connected.') }
}

// What the "ID token" says (Google sends it with the "openid" permission): the profile's name
// ("profile"), the address ("email"). It's a signed JSON; its middle part (base64url) holds
// them. Not checking the signature is fine: it came straight from Google (through our proxy).
export function idTokenClaims(idToken?: string): { name?: string; email?: string } {
  try {
    const base64 = idToken!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes)) // UTF-8, e.g. accents
  } catch {
    return {}
  }
}

// The Google profile's name, for Settings ("Connected as …")
const profileName = (idToken?: string) => idTokenClaims(idToken).name || undefined

// Forgets the sign-in on this device only. Its access isn't revoked at Google, like a Gmail account
// removed (gmail.ts removeAccount): Google would revoke SyncR's whole access for that account, so
// Mail and the other devices would be signed out too.
export function disconnect() {
  saveAuth(null)
}

// ---------- Calls ----------

// A valid access token (they last 1 hour), renewed through the proxy when (almost) expired.
async function accessToken() {
  const auth = loadAuth()
  if (!auth) throw new Error(t('Not connected to Google Calendar'))
  if (auth.accessToken && auth.expiresAt && auth.expiresAt > Date.now() + 60_000) {
    return auth.accessToken
  }
  const res = await tokenRequest({ refresh_token: auth.refreshToken })
  const answer = await res.text()
  // Signed out or in again meanwhile: this answer is for a sign-in that's gone
  const current = loadAuth()
  if (current?.refreshToken !== auth.refreshToken) throw new Error(t('Not connected to Google Calendar'))
  if (!res.ok) {
    // The sign-in was revoked (e.g. in the Google account's settings): only "invalid_grant"
    // means that. Other errors may pass: keep the sign-in, try again later.
    if (answer.includes('invalid_grant')) {
      saveAuth(null)
      throw new Error(t('Google Calendar sign-in expired. Connect again.'))
    }
    throw Object.assign(new Error(t('Google Calendar error ({status})', { status: res.status })), { status: res.status })
  }
  const data = JSON.parse(answer)
  saveAuth({ ...current, accessToken: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 })
  return data.access_token as string
}

// Calls the Calendar API (JSON in, JSON out), e.g. calendarApi('calendars/primary/events').
// If Google rejects the access token, gets a fresh one and tries once more. Errors carry the HTTP
// status, or offline when no answer came at all (calendarErrorPasses).
export async function calendarApi(path: string, init: RequestInit = {}) {
  const send = async () => {
    const token = await accessToken()
    try {
      return await fetch(`https://www.googleapis.com/calendar/v3/${path}`, {
        ...init,
        // Events never kept in the browser's cache files (Google doesn't forbid it). Only for reading: gmail.ts, googleApi
        cache: (init.method ?? 'GET') === 'GET' ? 'no-store' : 'default',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${token}`, // i18n-ok
        },
      })
    } catch (cause) {
      // No answer at all (no network yet after sleep, timed out): the browser only says "Failed to fetch"
      throw Object.assign(new Error(t('No connection to Google Calendar (offline?)'), { cause }), { offline: true })
    }
  }
  let res = await ((init.method ?? 'GET') === 'GET' ? readAgain(send) : send())
  if (res.status === 401) {
    const auth = loadAuth()
    if (auth) saveAuth({ refreshToken: auth.refreshToken, name: auth.name }) // forget the access token
    res = await send()
  }
  if (!res.ok) {
    const details = await res.text()
    throw Object.assign(new Error(t('Google Calendar {path} failed ({status}): {details}', { path, status: res.status, details })), { status: res.status })
  }
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

// A failed call in plain words (Reminders); Google's own text stays in the error's message (shown on hover)
export function calendarErrorText(error: unknown) {
  const status = (error as { status?: number } | null)?.status
  if (status && calendarErrorPasses(error)) return t('Google Calendar is busy right now')
  if (status) return t('Google Calendar error ({status})', { status })
  return error instanceof Error ? error.message : String(error)
}

// Whether trying again soon can help: no answer at all (also from the proxy renewing the
// sign-in), or Google busy. Not a refused request or an expired sign-in.
export function calendarErrorPasses(error: unknown) {
  const { offline, status = 0 } = (error ?? {}) as { offline?: boolean; status?: number }
  return !!offline || status === 429 || status >= 500
}
