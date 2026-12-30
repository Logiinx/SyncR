// A temporary error (a site busy or failing for a moment, a dropped connection) shows only when
// the retry fails too: a one-off hiccup that fixes itself shows nothing. Errors that won't fix
// themselves (signed out, a refused request) show at once. Used by Video, Reminders and Mail.
// failedBefore: the last try had failed too.
export const showError = (passing: boolean, failedBefore: boolean) => !passing || failedBefore

// Reading from Google (Gmail, Calendar): cut at once though the internet is fine, it's asked once more a
// second later. WebView2 does it now and then (gmail.ts, googleApi), and the next check may be 10 minutes
// away. Only for reading: a change sent twice could be made twice. Cut after a long wait: a bad
// connection, left to the next check.
const AT_ONCE_MS = 5000
const AGAIN_MS = 1000
export async function readAgain<T>(ask: () => Promise<T>): Promise<T> {
  const started = Date.now()
  try {
    return await ask()
  } catch (error) {
    const cut = (error as { offline?: boolean } | null)?.offline && Date.now() - started < AT_ONCE_MS
    if (!cut || navigator.onLine === false) throw error
    console.warn('Google: cut, asking again', error)
    await new Promise((resolve) => setTimeout(resolve, AGAIN_MS))
    return ask()
  }
}

// An answer that says "busy" or "trouble on our side": worth trying again
export const passingStatus = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status ?? 0
  return status === 429 || status >= 500
}
