// Helpers shared by the sign-ins: Dropbox (dropbox.ts), Google Calendar (google.ts) and Gmail
// (gmail.ts). All three use OAuth 2 with PKCE and leave the app (or, on the PC, open the
// browser) and come back with ?state=…&code=…
// The Android app opens them in a browser sheet over the app (Google refuses sign-ins inside an
// app's own page). They come back to the web version's address, which hands the answer to the
// app through a syncr://signin link (appSignInLink, BackToApp.tsx; onAppSignIn).

import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isAndroidApp } from './platform'

export type SignInKind = 'dropbox' | 'google' | 'gmail' // google = Calendar

// Where the Android app's sign-ins come back. A test build: the dev server on the PC, which the
// phone reaches through the USB cable (`adb reverse tcp:5173 tcp:5173`). Both addresses are
// already allowed at Dropbox and Google.
export const ANDROID_RETURN = __TEST_BUILD__ ? 'http://localhost:5173/' : 'https://logiinx.github.io/SyncR/' // i18n-ok

// The link that hands a sign-in back to the app. The test app has its own (scripts/android.mjs),
// so Android doesn't ask "SyncR or SyncR Dev?" when both are installed. Only test builds come
// back to the dev server, so the return page knows which app to open from its own address.
const APP_LINK = { release: 'syncr://signin', test: 'syncr-dev://signin' } // i18n-ok
const ownAppLink = () => (__TEST_BUILD__ ? APP_LINK.test : APP_LINK.release)
const returnPageLink = () => (location.hostname === 'localhost' ? APP_LINK.test : APP_LINK.release)

// Leaves the app for the sign-in page; the Android app opens it in a browser sheet instead (only
// these sign-in pages are allowed there: capabilities/phone.json). Throws if it can't.
export async function openSignInPage(url: string) {
  if (isAndroidApp()) await openUrl(url, 'inAppBrowser')
  else location.href = url
}

// ---------- State ----------

// The "state" sent with a sign-in: what it's for plus a random part, remembered until the
// return brings it back. The first part tells the returns apart. The random part shows that a
// return answers the sign-in started on this device, not a link someone else made. The Android
// app's start with "app-": the page they come back to hands them to the app.
export function newSignInState(kind: SignInKind) {
  const state = `${isAndroidApp() ? 'app-' : ''}${kind}-${base64Url(crypto.getRandomValues(new Uint8Array(16)))}`
  localStorage.setItem(`syncr.${kind}.state`, state)
  return state
}

// The sign-in answer in the address (what came after "?")
export const addressParams = () => new URL(location.href).searchParams

// What a sign-in return is for, from its state, or null (no state). Also a plain
// "google"/"gmail": a Google sign-in started before v0.38.9 (it fails as expired). A Dropbox
// sign-in started before then comes back without a state: dropbox.ts handles that. The Android
// app's ("app-…") only count in the app: on a web page, BackToApp hands them over instead.
export const returnKind = (params = addressParams()) =>
  (params.get('state')?.match(isAndroidApp() ? /^app-(dropbox|google|gmail)(-|$)/ : /^(dropbox|google|gmail)(-|$)/)?.[1] as SignInKind) ??
  null

// Web page (not the app): the syncr:// link that hands a sign-in started by the Android app back
// to it, or null
export function appSignInLink() {
  if (isAndroidApp() || !addressParams().get('state')?.startsWith('app-')) return null
  return returnPageLink() + location.search
}

// Android app: calls `handle` with each sign-in answer that comes back through a syncr://signin
// link, also the one that started the app (if Android had closed it meanwhile). Returns a stop.
export function onAppSignIn(handle: (params: URLSearchParams) => void) {
  if (!isAndroidApp()) return () => {}
  const take = (urls: string[] | null) => {
    for (const url of urls ?? []) {
      if (!url.startsWith(ownAppLink())) continue
      const params = new URL(url).searchParams
      // The link that started the app stays there after a reload: each answer only once
      const state = params.get('state')
      if (state && state === localStorage.getItem(HANDLED_KEY)) continue
      if (state) localStorage.setItem(HANDLED_KEY, state)
      handle(params)
    }
  }
  let stopped = false
  let stop = () => {}
  getCurrent().then(take).catch((e) => console.warn('No starting link', e))
  onOpenUrl(take).then((unlisten) => (stopped ? unlisten() : (stop = unlisten))).catch((e) => console.warn('No app links', e))
  return () => {
    stopped = true
    stop()
  }
}
const HANDLED_KEY = 'syncr.signin.handled' // i18n-ok

// True if the return brings back the state this device sent. Works once: the state is forgotten.
export function isOwnSignInState(kind: SignInKind, state: string | null) {
  const key = `syncr.${kind}.state` // i18n-ok
  const expected = localStorage.getItem(key)
  localStorage.removeItem(key)
  return !!expected && state === expected
}

// ---------- PKCE ----------

export function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export async function challengeFor(verifier: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64Url(new Uint8Array(hash))
}
