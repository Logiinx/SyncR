import { useEffect, useState } from 'react'

// How long "Copied" shows; on a pop-up card, the email then counts as read and its card goes
export const COPIED_MS = 2000

// A button that copies a text, and says for a moment whether it worked
export function useCopy(text: () => string, onCopied?: () => void) {
  const [state, setState] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!state) return
    const timer = window.setTimeout(() => setState(null), COPIED_MS + 500)
    return () => window.clearTimeout(timer)
  }, [state])
  const copy = () => {
    navigator.clipboard.writeText(text()).then(
      () => {
        setState('copied')
        onCopied?.()
      },
      (error) => {
        console.error(error)
        setState('failed')
      },
    )
  }
  return { state, copy }
}
