import { Component, type ErrorInfo, type ReactNode } from 'react'
import { deviceName } from './device'

// Catches a crash while drawing what's inside, which would otherwise empty the whole window, and
// shows `fallback` in its place (CrashMessage.tsx). React removes the crashed part first, as if it
// was closed: its editors save their waiting edit. An error in the fallback goes to the next
// boundary around this one.

export interface Crash {
  error: unknown
  ranFor: number // how long the part had been there, in ms
  tries: number // how many times it was drawn anew before
  details: () => string // for "Copy details"
  retry: () => void // draws the part anew
}

interface Props {
  fallback: (crash: Crash) => ReactNode
  children: ReactNode
}

class CrashBoundary extends Component<Props, { crashed: { error: unknown; at: number } | null }> {
  state: { crashed: { error: unknown; at: number } | null } = { crashed: null }
  since = Date.now()
  tries = 0
  where = ''

  static getDerivedStateFromError(error: unknown) {
    return { crashed: { error, at: Date.now() } }
  }

  componentDidCatch(_error: unknown, info: ErrorInfo) {
    this.where = info.componentStack ?? ''
  }

  retry = () => {
    this.tries++
    this.since = Date.now()
    this.setState({ crashed: null })
  }

  render() {
    const { crashed } = this.state
    if (!crashed) return this.props.children
    const { error, at } = crashed
    return this.props.fallback({
      error,
      ranFor: at - this.since,
      tries: this.tries,
      retry: this.retry,
      details: () =>
        [
          `SyncR ${__APP_VERSION__} · ${deviceName()} · ${new Date(at).toISOString()}`, // i18n-ok
          error instanceof Error ? (error.stack ?? String(error)) : String(error),
          this.where.trim(),
        ].join('\n\n'),
    })
  }
}

export default CrashBoundary
