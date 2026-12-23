import { useEffect, useRef, useState } from 'react'
import { Ban, RotateCcw } from 'lucide-react'
import { t } from './i18n'
import { SettingRow } from './SettingsCard'
import { checkKeys, defaultKeys, heldText, keysText, resetShortcut, setShortcut, shortcutKeys, shortcutName, useChangedShortcuts, waitForKeys, type ShortcutId } from './shortcuts'

// A shortcut you can change (Settings → Shortcuts, mockup rebind-shortcuts.html 1A): click its keys,
// press the new ones, saved at once. Refused ones say why under the name, and the box still waits.

export default function ShortcutRow({ id, desc }: { id: ShortcutId; desc?: string }) {
  const changed = useChangedShortcuts()[id] !== undefined
  const keys = shortcutKeys(id)
  const [waiting, setWaiting] = useState(false)
  const [held, setHeld] = useState('') // "Ctrl+Alt+" while only those are down
  const [refused, setRefused] = useState('')
  const box = useRef<HTMLButtonElement>(null)
  const controls = useRef<HTMLSpanElement>(null)
  const name = shortcutName(id)

  useEffect(() => {
    if (!waiting) return
    const resume = waitForKeys()
    const stop = () => {
      setWaiting(false)
      setRefused('')
    }
    const showHeld = (e: KeyboardEvent) => {
      const down = heldText({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey })
      setHeld(down.length ? `${down.join('+')}+` : '')
    }
    const onDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (['Control', 'Alt', 'Shift', 'AltGraph', 'Meta'].includes(e.key)) return showHeld(e) // i18n-ok
      if (e.repeat) return
      if (e.key === 'Escape') return stop()
      const answer = checkKeys(id, e)
      if ('refused' in answer) {
        setHeld('')
        return setRefused(answer.refused)
      }
      setShortcut(id, answer.keys)
      stop()
    }
    const onUp = (e: KeyboardEvent) => {
      e.preventDefault()
      showHeld(e)
    }
    const onPointer = (e: PointerEvent) => {
      if (!controls.current?.contains(e.target as Node)) stop()
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    window.addEventListener('pointerdown', onPointer, true)
    window.addEventListener('blur', stop)
    return () => {
      resume()
      setHeld('')
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
      window.removeEventListener('pointerdown', onPointer, true)
      window.removeEventListener('blur', stop)
    }
  }, [waiting, id])

  // ↺ refused: its red line goes at the next click anywhere
  useEffect(() => {
    if (waiting || !refused) return
    const clear = () => setRefused('')
    window.addEventListener('pointerdown', clear, true)
    return () => window.removeEventListener('pointerdown', clear, true)
  }, [waiting, refused])

  // The icon clicked goes away: the cursor moves to the box, or Escape would no longer close Settings
  const turnOff = () => {
    setShortcut(id, null)
    setWaiting(false)
    setRefused('')
    box.current?.focus()
  }
  const reset = () => {
    setRefused(resetShortcut(id))
    box.current?.focus()
  }

  const text = keys ? keysText(keys) : t('Off|shortcut')
  const hint = waiting ? (keys ? t('Esc: keep {keys}.', { keys: text }) : t('Esc: leave it off.')) : desc
  return (
    <SettingRow label={name} desc={refused ? <span className="settings-key-taken" role="alert">{refused}</span> : hint}>
      <span className="settings-keys" ref={controls}>
        {/* The icons after it: the boxes stay lined up, and this one doesn't move when clicked */}
        <button
          ref={box}
          className={`settings-key${waiting ? ' waiting' : keys ? '' : ' none'}`}
          aria-label={`${name}: ${waiting ? t('Press new keys…') : text}`}
          onClick={() => {
            setRefused('')
            setWaiting(!waiting)
          }}
        >
          {waiting ? held || t('Press new keys…') : text}
        </button>
        {waiting && keys && (
          <button className="icon-button" title={t('Turn off')} onClick={turnOff}>
            <Ban size={14} />
          </button>
        )}
        {!waiting && changed && (
          <button className="icon-button" title={t('Back to default: {keys}', { keys: keysText(defaultKeys(id)) })} onClick={reset}>
            <RotateCcw size={14} />
          </button>
        )}
      </span>
    </SettingRow>
  )
}
