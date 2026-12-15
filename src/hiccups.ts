// A temporary error (a site busy or failing for a moment, a dropped connection) shows only when
// the retry fails too: a one-off hiccup that fixes itself shows nothing. Errors that won't fix
// themselves (signed out, a refused request) show at once. Used by Video, Reminders and Mail.
// failedBefore: the last try had failed too.
export const showError = (passing: boolean, failedBefore: boolean) => !passing || failedBefore

// An answer that says "busy" or "trouble on our side": worth trying again
export const passingStatus = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status ?? 0
  return status === 429 || status >= 500
}
