import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { StickyNote } from 'lucide-react'
import './index.css'
import { applyAppearance, currentZoom, loadAppearance } from './appearance'
import { blockBrowserMenu } from './browserMenu'
import { readLanguageAgain, t, useLanguage } from './i18n'
import { isPcApp } from './platform'
import { setUpScrollbars } from './scrollbars'

// The quick card's box (PC, Ctrl+Alt+N anywhere in Windows): a page of its own in a see-through
// window (quick_card.rs), made at the first press, then kept hidden between two uses. So the text
// typed in it stays until it's saved, or until SyncR closes (never written anywhere).
// Enter: the box goes at once and the main window saves the text as a Board card
// (quickCardSave.ts). It answers, and the badge says so; not saved, the text is back in the box.

declare global {
  interface Window {
    openQuickCard?: () => void // called by Rust (tell_page in quick_card.rs)
    closeQuickCard?: () => void
    quickCardSaved?: (id: string, ok: boolean) => void // the main window's answer (quick_card_saved)
  }
}

// The window at 100 %: the box's width, and room under it for more lines and the list of notes
const WIDTH = 460
const HEIGHT = 400
const ANSWER_MS = 10_000 // the main window hasn't answered by then: taken as not saved

const send = (action: 'loaded' | 'ready' | 'close' | 'saved' | 'not-saved', more?: { width: number; height: number } | { text: string }) => {
  if (isPcApp()) invoke('quick_card', { action, ...more }).catch(console.error)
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
  // Sent, no answer yet: the texts by id, with their timer
  const [waiting] = useState(() => new Map<string, { text: string; timer: number }>())
  // The last one not saved. Sent again unchanged, it keeps its id: the main window may have saved
  // it after all, and that must not make two cards.
  const failed = useRef<{ id: string; text: string } | null>(null)

  // The box goes first, then the window: the next opening never starts on an old picture of it
  const close = useCallback(() => {
    setOpen(false)
    whenDrawn(() => send('close'))
  }, [])

  const answered = useCallback((id: string, ok: boolean) => {
    const sent = waiting.get(id)
    if (sent) {
      window.clearTimeout(sent.timer)
      waiting.delete(id)
    }
    if (ok) {
      // Saved after all, when it was already back in the box: out of it, unless it was changed
      const late = failed.current
      if (!sent && late?.id === id) setText((now) => (now.trim() === late.text ? '' : now))
      if (late?.id === id) failed.current = null
      if (sent || late?.id === id) send('saved', { text: t('Board') })
    } else if (sent) {
      failed.current = { id, text: sent.text }
      // Above what was typed since
      setText((now) => (now.trim() ? `${sent.text}\n${now}` : sent.text))
      send('not-saved', { text: t('Not saved: still in the box') })
    }
  }, [waiting])

  const save = () => {
    const card = text.trim()
    if (!card) return
    const id = failed.current?.text === card ? failed.current.id : crypto.randomUUID()
    waiting.set(id, { text: card, timer: window.setTimeout(() => answered(id, false), ANSWER_MS) })
    setText('')
    close()
    invoke('quick_card_save', { id, text: card }).catch((error) => {
      console.error('Quick card not sent', error)
      answered(id, false)
    })
  }

  // The look and language are read again each time: they may have changed since the last one
  useEffect(() => {
    window.openQuickCard = () => {
      applyAppearance(loadAppearance())
      readLanguageAgain()
      setOpen(true)
      whenDrawn(() => send('ready', { width: WIDTH * currentZoom(), height: HEIGHT * currentZoom() }))
    }
    window.closeQuickCard = close
    window.quickCardSaved = answered
    send('loaded')
    return () => {
      window.openQuickCard = undefined
      window.closeQuickCard = undefined
      window.quickCardSaved = undefined
    }
  }, [close, answered])

  return open ? <Box text={text} setText={setText} save={save} close={close} /> : null
}

function Box({ text, setText, save, close }: { text: string; setText: (text: string) => void; save: () => void; close: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)

  // Ready to type, after what was left in it. Another window taking the focus closes it (not
  // before it had the focus: Windows gives it a moment after the window shows), and so does a
  // click around it: the window is bigger than the box.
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
    const onPress = (e: PointerEvent) => !box.current?.contains(e.target as Node) && close()
    addEventListener('focus', onFocus)
    addEventListener('blur', onBlur)
    addEventListener('pointerdown', onPress)
    return () => {
      removeEventListener('focus', onFocus)
      removeEventListener('blur', onBlur)
      removeEventListener('pointerdown', onPress)
    }
  }, [close])

  return (
    <div
      ref={box}
      className="quick-card"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') close()
        else if (e.key === 'Enter' && !e.shiftKey) save()
        else if (e.key !== 'Tab') return // Tab: the cursor has nowhere else to go
        e.preventDefault()
      }}
      // A click beside the text keeps the cursor in it
      onMouseDown={(e) => e.target !== field.current && e.preventDefault()}
    >
      <span className="quick-card-place">
        <StickyNote size={15} />
        {t('Board')}
      </span>
      <textarea ref={field} rows={1} value={text} placeholder={t('New card')} onChange={(e) => setText(e.target.value)} />
    </div>
  )
}

applyAppearance(loadAppearance())
setUpScrollbars()
blockBrowserMenu()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuickCard />
  </StrictMode>,
)
