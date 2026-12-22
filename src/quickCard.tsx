import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import './index.css'
import { applyAppearance, currentZoom, loadAppearance } from './appearance'
import { readLanguageAgain, t, useLanguage } from './i18n'
import { isPcApp } from './platform'

// The quick card's box (PC, Ctrl+Alt+N anywhere in Windows): a page of its own in a see-through
// window (quick_card.rs), made at the first press, then kept hidden between two uses. So the text
// typed in it stays until it's saved, or until SyncR closes (never written anywhere).
// Enter will save it as a Board card (next step): for now the box only opens and closes.

declare global {
  interface Window {
    openQuickCard?: () => void // called by Rust (tell_page in quick_card.rs)
    closeQuickCard?: () => void
  }
}

// The window at 100 %: the box's width, and room under it for more lines and the list of notes
const WIDTH = 460
const HEIGHT = 400

const send = (action: 'loaded' | 'ready' | 'close', size?: { width: number; height: number }) => {
  if (isPcApp()) invoke('quick_card', { action, ...size }).catch(console.error)
}

// Once the page is drawn (two frames), or after 100 ms: a hidden window may get no frames
function whenDrawn(then: () => void) {
  let done = false
  const once = () => {
    if (!done) then()
    done = true
  }
  requestAnimationFrame(() => requestAnimationFrame(once))
  setTimeout(once, 100)
}

function QuickCard() {
  useLanguage()
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')

  // The box goes first, then the window: the next opening never starts on an old picture of it
  const close = useCallback(() => {
    setOpen(false)
    whenDrawn(() => send('close'))
  }, [])

  // The look and language are read again each time: they may have changed since the last one
  useEffect(() => {
    window.openQuickCard = () => {
      applyAppearance(loadAppearance())
      readLanguageAgain()
      setOpen(true)
      whenDrawn(() => send('ready', { width: WIDTH * currentZoom(), height: HEIGHT * currentZoom() }))
    }
    window.closeQuickCard = close
    send('loaded')
    return () => {
      window.openQuickCard = undefined
      window.closeQuickCard = undefined
    }
  }, [close])

  return open ? <Box text={text} setText={setText} close={close} /> : null
}

function Box({ text, setText, close }: { text: string; setText: (text: string) => void; close: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)

  // Ready to type, after what was left in it. Another window taking the focus closes it (not
  // before it had the focus: Windows gives it a moment after the window shows).
  useEffect(() => {
    const end = field.current?.value.length ?? 0
    field.current?.focus()
    field.current?.setSelectionRange(end, end)
    let had = document.hasFocus()
    const onFocus = () => {
      had = true
      field.current?.focus()
    }
    const onBlur = () => had && close()
    addEventListener('focus', onFocus)
    addEventListener('blur', onBlur)
    return () => {
      removeEventListener('focus', onFocus)
      removeEventListener('blur', onBlur)
    }
  }, [close])

  return (
    <div
      className="quick-card"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        close()
      }}
    >
      <textarea ref={field} rows={1} value={text} placeholder={t('New card')} onChange={(e) => setText(e.target.value)} />
    </div>
  )
}

applyAppearance(loadAppearance())
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuickCard />
  </StrictMode>,
)
